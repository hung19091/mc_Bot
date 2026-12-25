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

// 任務 take 步驟從箱子借來、還沒還的東西（taskManager 開始任務時登記，還完清掉）：存倉不能存走、不能丟，不然還不回去
let borrowedRecords = [];

/** 登記目前任務借來的紀錄（[{ names: [...] }]）；傳空陣列代表都還了。 */
function trackBorrowed(records) {
    borrowedRecords = Array.isArray(records) ? records : [];
}

const isBorrowed = (name) => borrowedRecords.some((record) => Array.isArray(record.names) && record.names.includes(name));

// 鑽石、獄髓的工具（劍、斧、鋤、鎬、鏟）：好工具留著用（木石鐵金的劍斧鋤是廢裝，分類倉儲丟垃圾桶）
const GOOD_TOOL_PATTERN = /^(diamond|netherite)_(sword|axe|hoe|pickaxe|shovel)$/;

/**
 * 存倉時要保留在身上的：鏟子、鎬子、牛排、釣竿、鑽石／獄髓工具、任務借來還沒還的東西。
 * 舊的倉儲區存倉（mining/storage.js）、分類倉儲（sort/sortItems.js）都用這個，兩邊留的東西一樣。
 * @param {string} name
 * @returns {boolean}
 */
function isProtectedItem(name) {
    return name.includes('shovel') || name.includes('pickaxe') || name === 'cooked_beef' || name === 'fishing_rod'
        || GOOD_TOOL_PATTERN.test(name) || isBorrowed(name);
}

// 倉儲區全滿、背包也沒空位時會丟掉雜物，這些東西一定留著（必要物資與貴重物品）。要多留什麼加在這裡。
const KEEP_ITEM_NAMES = new Set([
    'cooked_beef', 'fishing_rod', 'shears', 'bow', 'crossbow', 'trident', 'mace', 'shield', 'elytra',
    'crafting_table', 'totem_of_undying', 'enchanted_book', 'golden_apple', 'enchanted_golden_apple',
    'nether_star', 'beacon', 'dragon_egg', 'dragon_head', 'wither_skeleton_skull', 'heavy_core',
    'diamond', 'diamond_block', 'emerald', 'emerald_block', 'netherite_ingot', 'netherite_scrap',
    'netherite_block', 'ancient_debris', 'netherite_upgrade_smithing_template', 'experience_bottle'
]);
// 工具、武器、盔甲、界伏盒（含各色）
const KEEP_ITEM_PATTERN = /(_sword|_axe|_pickaxe|_shovel|_hoe|_helmet|_chestplate|_leggings|_boots|shulker_box|_smithing_template)$/;
// 怪物掉落的廢裝：皮、鐵、金、鎖鏈盔甲，有附魔也丟（身上穿著的不在背包裡，不會被丟）
const JUNK_ARMOR_PATTERN = /^(leather|iron|golden|chainmail)_(helmet|chestplate|leggings|boots)$/;

/**
 * 丟雜物時要不要留著：核心物資、工具武器、鑽石以上的盔甲、貴重物品、有附魔的東西；皮、鐵、金、鎖鏈盔甲一律丟。
 * @param {{name: string, enchants?: any[]}} item
 * @returns {boolean}
 */
function isKeepItem(item) {
    if (JUNK_ARMOR_PATTERN.test(item.name)) return false;
    if (isProtectedItem(item.name) || KEEP_ITEM_NAMES.has(item.name) || KEEP_ITEM_PATTERN.test(item.name)) return true;
    try {
        return Array.isArray(item.enchants) && item.enchants.length > 0;
    } catch {
        return false;
    }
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
    trackBorrowed,
    TOSS_CONFIG,
    getCarriedItems,
    tossAllItems,
    SUPPLY_REQUIREMENTS,
    getItemCount,
    hasItem,
    hasRequiredSupplies,
    describeMissingSupplies,
    isProtectedItem,
    isKeepItem,
    isInventoryFull
};
