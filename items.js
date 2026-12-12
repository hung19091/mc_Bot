// 背包相關的判斷：物品數量、三件套是否齊全、背包是否已滿。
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
    return name.includes('shovel') || name.includes('pickaxe') || name === 'cooked_beef';
}

function isInventoryFull(bot) {
    return bot.inventory.emptySlotCount() <= INVENTORY_FULL_EMPTY_SLOTS;
}

module.exports = {
    SUPPLY_REQUIREMENTS,
    getItemCount,
    hasItem,
    hasRequiredSupplies,
    describeMissingSupplies,
    isProtectedItem,
    isInventoryFull
};
