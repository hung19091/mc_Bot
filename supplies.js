// 補給模組：缺少三件套時從「裝備區」告示牌旁的箱子拿取。
const { WARP_BASE_COMMAND, TELEPORT_WAIT_MS, SUPPLY_SIGN_KEYWORD } = require('./config');
const { findSignChest, openChestNearby } = require('./signChest');
const { SUPPLY_REQUIREMENTS, getItemCount, hasItem, hasRequiredSupplies } = require('./items');
const { sleep, notifyMaster } = require('./utils');

const SUPPLY_CONFIG = {
    actionPauseMs: 300,
    afterCloseChestWaitMs: 500
};

/**
 * 從箱子拿取指定物品；箱子內同類物品分多疊時會合併計算。
 * @returns {Promise<number>} 實際要求拿取的數量
 */
async function withdrawFromChest(chest, matcher, wantedCount, label) {
    const stacks = chest.containerItems().filter((item) => matcher(item.name));
    if (stacks.length === 0) {
        console.log(`⚠️ [補給警告] 箱子裡沒有${label}了！`);
        return 0;
    }

    // 同一種物品（同 type）才能一次 withdraw，取數量最多的那種
    const totals = new Map();
    for (const item of stacks) {
        totals.set(item.type, (totals.get(item.type) || 0) + item.count);
    }
    const [type, available] = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
    const amount = Math.min(wantedCount, available);

    console.log(`📥 [補給] 從箱子拿取${label} x${amount}`);
    await chest.withdraw(type, null, amount);
    await sleep(SUPPLY_CONFIG.actionPauseMs);
    return amount;
}

/**
 * 檢查三件套，有缺時前往裝備區補給。
 * @param {import('mineflayer').Bot} bot
 * @param {{isCancelled?: () => boolean, skipWarp?: boolean}} [options]
 *   skipWarp：已在基地時（例如剛存完倉）不必再傳送一次
 * @returns {Promise<boolean>} 是否已備齊物資
 */
async function checkAndSupply(bot, options = {}) {
    const isCancelled = options.isCancelled || (() => false);

    try {
        if (hasRequiredSupplies(bot)) {
            console.log('✅ [補給檢查] 物品齊全，準備出發！');
            return true;
        }

        console.log('⚠️ [補給檢查] 物資有缺少，準備前往裝備區補給...');
        if (!options.skipWarp) {
            bot.chat(WARP_BASE_COMMAND);
            await sleep(TELEPORT_WAIT_MS);
        }
        if (isCancelled()) {
            return false;
        }

        const { chest: chestBlock, reason } = findSignChest(bot, SUPPLY_SIGN_KEYWORD);
        if (!chestBlock) {
            console.log(`❌ [補給錯誤] ${reason}`);
            notifyMaster(bot, `❌ ${reason}！`);
            return false;
        }

        console.log('🚶 [補給] 正在走向補給箱子...');
        const chest = await openChestNearby(bot, chestBlock, isCancelled);
        if (!chest) {
            if (!isCancelled()) {
                notifyMaster(bot, '❌ 無法靠近或開啟補給箱。');
            }
            return false;
        }

        try {
            if (!hasItem(bot, 'shovel')) {
                await withdrawFromChest(chest, (name) => name.includes('shovel'), 1, '鏟子');
            }
            if (!isCancelled() && !hasItem(bot, 'pickaxe')) {
                await withdrawFromChest(chest, (name) => name.includes('pickaxe'), 1, '十字鎬');
            }
            const neededSteak = SUPPLY_REQUIREMENTS.steakTargetCount - getItemCount(bot, 'cooked_beef');
            if (!isCancelled() && neededSteak > 0) {
                await withdrawFromChest(chest, (name) => name === 'cooked_beef', neededSteak, '牛排');
            }
        } finally {
            chest.close();
        }
        await sleep(SUPPLY_CONFIG.afterCloseChestWaitMs);

        if (isCancelled()) {
            return false;
        }

        // 拿完再驗證一次，箱子物資不足時回傳 false，避免無限循環
        if (hasRequiredSupplies(bot)) {
            console.log('✅ [補給檢查] 補給完畢，準備出發！');
            return true;
        }

        console.log('❌ [補給失敗] 箱子物資不足，無法補齊三件套！安全停工。');
        notifyMaster(bot, '❌ 裝備箱物資不夠我補給，請主人幫忙手動補貨！');
        return false;
    } catch (err) {
        console.error('❌ [補給模組異常]', err);
        return false;
    }
}

module.exports = { checkAndSupply };
