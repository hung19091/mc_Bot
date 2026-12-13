// 把選單視窗（箱子介面的 GUI）轉成看得懂的文字：標題、每一格的名稱與說明。
// 1.20.4 的標題與物品自訂名稱都是文字元件（JSON 字串或 NBT 物件），要先轉回純文字。

const FORMATTING_CODE_PATTERN = /§[0-9a-fk-or]/gi;

function chatToText(bot, value) {
    if (value === null || value === undefined) return '';
    const ChatMessage = require('prismarine-chat')(bot.registry);
    let text;
    if (typeof value === 'object') {
        text = (value instanceof ChatMessage ? value : ChatMessage.fromNotch(value)).toString();
    } else {
        try {
            text = new ChatMessage(JSON.parse(value)).toString();
        } catch {
            text = String(value);
        }
    }
    return text.replace(FORMATTING_CODE_PATTERN, '').trim();
}

/** 視窗標題的純文字。 */
function windowTitle(bot, window) {
    return chatToText(bot, window.title);
}

/** 物品顯示的名稱：有自訂名稱用自訂名稱，否則用物品原名。 */
function itemName(bot, item) {
    return item.customName ? chatToText(bot, item.customName) : item.displayName;
}

/** 物品說明（lore）各行的純文字。 */
function itemLore(bot, item) {
    const lore = item.customLore;
    if (!lore) return [];
    return (Array.isArray(lore) ? lore : [lore]).map((line) => chatToText(bot, line)).filter(Boolean);
}

/**
 * 視窗上半部（不含玩家背包）每個有東西的格子。
 * @returns {{slot: number, name: string, lore: string[], item: object}[]}
 */
function listWindowItems(bot, window) {
    return window.containerItems().map((item) => ({
        slot: item.slot,
        name: itemName(bot, item),
        lore: itemLore(bot, item),
        item
    }));
}

/** 印出整個視窗，給設定 click 步驟時參考。 */
function logWindow(bot, window, label) {
    console.log(`🪟 [${label}] 跳出視窗：${windowTitle(bot, window)}`);
    for (const { slot, name, lore, item } of listWindowItems(bot, window)) {
        const loreText = lore.length > 0 ? ` ｜ ${lore.join(' / ')}` : '';
        console.log(`    槽 ${String(slot).padStart(2)} ｜ ${name} x${item.count}（${item.name}）${loreText}`);
    }
}

module.exports = { chatToText, windowTitle, listWindowItems, logWindow };
