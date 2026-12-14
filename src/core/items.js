// 背包相關的判斷與操作：物品數量、三件套是否齊全、背包是否已滿、丟出所有物品。
const { sleep, errorMessage } = require('./utils');
const SUPPLY_REQUIREMENTS = {
    steakMinToStart: 20, // 少於此數就回去補給
    steakTargetCount: 64 // 補給時補到此數
};

// 空格數小於等於此值視為背包已滿
const INVENTORY_FULL_EMPTY_SLOTS = 2;

/**
 * 計算名稱含有關鍵字的物品總數（會加總多個堆疊）。
 * @param {import('mineflayer').Bot} bot
 * @param {string} keyword
 * @returns {number}
 */
function getItemCount(bot, keyword) {
    return bot.inventory.items()
        .filter((item) => item.name.includes(keyword))
        .reduce((sum, item) => sum + item.count, 0);
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {string} keyword
 * @param {number} [minCount=1]
 * @returns {boolean}
 */
function hasItem(bot, keyword, minCount = 1) {
    return getItemCount(bot, keyword) >= minCount;
}

/**
 * 是否帶齊鏟子、十字鎬與足夠的牛排。
 * @param {import('mineflayer').Bot} bot
 * @returns {boolean}
 */
function hasRequiredSupplies(bot) {
    return hasItem(bot, 'shovel')
        && hasItem(bot, 'pickaxe')
        && hasItem(bot, 'cooked_beef', SUPPLY_REQUIREMENTS.steakMinToStart);
}

/**
 * 列出缺少的三件套，供失敗訊息使用。
 * @param {import('mineflayer').Bot} bot
 * @returns {string[]} 例如 ['鏟子', '牛排 12/20']，齊全時為空陣列
 */
function describeMissingSupplies(bot) {
    const missing = [];
    if (!hasItem(bot, 'shovel')) missing.push('鏟子');
    if (!hasItem(bot, 'pickaxe')) missing.push('十字鎬');
    const steak = getItemCount(bot, 'cooked_beef');
    if (steak < SUPPLY_REQUIREMENTS.steakMinToStart) missing.push(`牛排 ${steak}/${SUPPLY_REQUIREMENTS.steakMinToStart}`);
    return missing;
}

/**
 * 存倉時要保留在身上的核心物資。
 * @param {string} name
 * @returns {boolean}
 */
function isProtectedItem(name) {
    return name.includes('shovel') || name.includes('pickaxe') || name === 'cooked_beef' || name === 'fishing_rod';
}

function isInventoryFull(bot) {
    return bot.inventory.emptySlotCount() <= INVENTORY_FULL_EMPTY_SLOTS;
}

const TOSS_CONFIG = {
    pauseMs: 150,   // 每丟一疊的間隔，太快可能被伺服器忽略
    settleMs: 300,  // 一輪丟完後等伺服器同步
    maxRounds: 3    // 沒丟乾淨時最多再丟幾輪
};

/**
 * 身上所有物品：合成格、盔甲、背包、快捷欄與副手（slot 0 是合成結果預覽，不算）。
 * @param {import('mineflayer').Bot} bot
 * @returns {Array<any>}
 */
function getCarriedItems(bot) {
    return bot.inventory.slots.filter((item, slot) => item && slot !== 0);
}

/**
 * 丟出身上所有物品（包含工具、牛排與盔甲）；丟完會確認，沒丟乾淨就再丟一輪。
 * @param {import('mineflayer').Bot} bot
 * @returns {Promise<{tossed: number, remaining: number}>}
 */
async function tossAllItems(bot) {
    if (bot.currentWindow) {
        bot.closeWindow(bot.currentWindow);
    }

    const initialCount = getCarriedItems(bot).length;
    for (let round = 1; round <= TOSS_CONFIG.maxRounds; round++) {
        const items = getCarriedItems(bot);
        if (items.length === 0) {
            break;
        }

        for (const item of items) {
            try {
                await bot.tossStack(item);
                await sleep(TOSS_CONFIG.pauseMs);
            } catch (err) {
                console.log(`⚠️ [丟棄] 無法丟出 ${item.name}：${errorMessage(err)}`);
            }
        }
        await sleep(TOSS_CONFIG.settleMs);
    }

    const remaining = getCarriedItems(bot).length;
    const tossed = initialCount - remaining;
    console.log(`🗑️ [丟棄] 丟出 ${tossed} 疊，剩 ${remaining} 疊`);
    return { tossed, remaining };
}

module.exports = {
    TOSS_CONFIG,
    getCarriedItems,
    tossAllItems,
    SUPPLY_REQUIREMENTS,
    getItemCount,
    hasItem,
    hasRequiredSupplies,
    describeMissingSupplies,
    isProtectedItem,
    isInventoryFull
};
