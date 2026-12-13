// 存倉模組：把背包中非核心物資存進「倉儲區」告示牌旁的箱子。
const { STORAGE_SIGN_KEYWORD } = require('../../config');
const { findSignChest, runChestTransaction } = require('./signChest');
const { isProtectedItem, isInventoryFull } = require('../core/items');
const { sleep, errorMessage, notifyMaster } = require('../core/utils');

const STORAGE_CONFIG = {
    depositPauseMs: 200
};

const CHEST_FULL_REASON = '倉儲箱已滿';

function getStorableItems(bot) {
    return bot.inventory.items().filter((item) => !isProtectedItem(item.name));
}

/**
 * 存入所有非核心物資。一件都存不進去時回傳原因字串，讓重試流程直接停止。
 * @returns {Promise<string|undefined>}
 */
async function depositStorableItems(chest, items, isCancelled) {
    let storedCount = 0;
    let failedCount = 0;

    for (const item of items) {
        if (isCancelled()) {
            return undefined;
        }
        try {
            await chest.deposit(item.type, null, item.count);
            storedCount += 1;
            console.log(`✅ [儲存] 存入: ${item.name} x${item.count}`);
            await sleep(STORAGE_CONFIG.depositPauseMs);
        } catch (depositErr) {
            failedCount += 1;
            console.log(`⚠️ [儲存] 無法存入 ${item.name}：${errorMessage(depositErr)}`);
        }
    }

    // 全部丟錯代表箱子沒空間，重試也沒用
    if (storedCount === 0 && failedCount > 0) {
        return CHEST_FULL_REASON;
    }
    return undefined;
}

/**
 * 依告示牌關鍵字找到箱子並存入非核心物資；存完會驗證背包，沒存進去就重試。
 * @param {import('mineflayer').Bot} bot
 * @param {string} [keyword]
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<boolean>} 存完後背包已不再是滿的才回傳 true
 */
async function storeAllItemsToSignChest(bot, keyword = STORAGE_SIGN_KEYWORD, isCancelled = () => false) {
    try {
        if (getStorableItems(bot).length === 0) {
            console.log('ℹ️ [儲存] 身上沒有需要存放的物品。');
            return true;
        }

        const { chest: chestBlock, reason } = findSignChest(bot, keyword);
        if (!chestBlock) {
            console.log(`❌ [儲存] ${reason}`);
            notifyMaster(bot, `❌ ${reason}！`);
            return false;
        }

        console.log('🚶 [儲存] 正在走向指定的箱子...');
        const result = await runChestTransaction(bot, chestBlock, {
            label: '儲存',
            isCancelled,
            isDone: () => getStorableItems(bot).length === 0,
            work: (chest) => depositStorableItems(chest, getStorableItems(bot), isCancelled)
        });

        if (result.reason === 'cancelled') {
            return false;
        }
        if (result.ok) {
            // 成功時不私訊主人，避免洗版
            console.log('🎉 [儲存] 身上物品已存入倉儲箱！');
            return true;
        }
        if (result.reason === 'open_failed') {
            notifyMaster(bot, '❌ 無法靠近或開啟儲物箱。');
            return false;
        }

        // 沒有全部存進去：只要背包不再是滿的，仍可繼續工作
        const leftover = getStorableItems(bot).length;
        if (isInventoryFull(bot)) {
            notifyMaster(bot, `❌ 存倉後背包仍是滿的（剩 ${leftover} 疊沒存進去），${CHEST_FULL_REASON === result.reason ? '倉儲箱已滿' : '請檢查倉儲箱'}！`);
            return false;
        }
        notifyMaster(bot, `⚠️ 還有 ${leftover} 疊物品沒存進去，倉儲箱可能快滿了。`);
        return true;
    } catch (err) {
        console.error('❌ [儲存錯誤]', err);
        notifyMaster(bot, '❌ 執行儲存時發生錯誤。');
        return false;
    }
}

module.exports = { storeAllItemsToSignChest };
