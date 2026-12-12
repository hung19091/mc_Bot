// 存倉模組：把背包中非核心物資存進「倉儲區」告示牌旁的箱子。
const { STORAGE_SIGN_KEYWORD } = require('./config');
const { findSignChest, openChestNearby } = require('./signChest');
const { isProtectedItem, isInventoryFull } = require('./items');
const { sleep, errorMessage, notifyMaster } = require('./utils');

const STORAGE_CONFIG = {
    depositPauseMs: 200
};

/**
 * 依告示牌關鍵字找到箱子並存入非核心物資。
 * @param {import('mineflayer').Bot} bot
 * @param {string} [keyword]
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<boolean>} 存完後背包已不再是滿的才回傳 true
 */
async function storeAllItemsToSignChest(bot, keyword = STORAGE_SIGN_KEYWORD, isCancelled = () => false) {
    try {
        const { chest: chestBlock, reason } = findSignChest(bot, keyword);
        if (!chestBlock) {
            console.log(`❌ [儲存] ${reason}`);
            notifyMaster(bot, `❌ ${reason}！`);
            return false;
        }

        console.log('🚶 [儲存] 正在走向指定的箱子...');
        const chest = await openChestNearby(bot, chestBlock, isCancelled);
        if (!chest) {
            if (!isCancelled()) {
                notifyMaster(bot, '❌ 無法靠近或開啟儲物箱。');
            }
            return false;
        }

        let failedCount = 0;
        try {
            for (const item of bot.inventory.items()) {
                if (isCancelled()) {
                    return false;
                }
                if (isProtectedItem(item.name)) {
                    continue;
                }

                try {
                    await chest.deposit(item.type, null, item.count);
                    console.log(`✅ [儲存] 成功存入: ${item.name} x${item.count}`);
                    await sleep(STORAGE_CONFIG.depositPauseMs);
                } catch (depositErr) {
                    failedCount += 1;
                    console.log(`⚠️ [儲存] 無法存入 ${item.name}：${errorMessage(depositErr)}`);
                }
            }
        } finally {
            chest.close();
        }

        if (isInventoryFull(bot)) {
            notifyMaster(bot, `❌ 存倉後背包仍是滿的（${failedCount} 種物品存入失敗），倉儲箱可能已滿！`);
            return false;
        }

        if (failedCount > 0) {
            notifyMaster(bot, `⚠️ 有 ${failedCount} 種物品存入失敗，倉儲箱可能快滿了。`);
        } else {
            notifyMaster(bot, '🎉 身上物品已存入倉儲箱！');
        }
        return true;
    } catch (err) {
        console.error('❌ [儲存錯誤]', err);
        notifyMaster(bot, '❌ 執行儲存時發生錯誤。');
        return false;
    }
}

module.exports = { storeAllItemsToSignChest };
