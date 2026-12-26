// 界伏盒物品的內容（1.20.4：放在物品 NBT 的 BlockEntityTag.Items）。
const nbt = require('prismarine-nbt');

const SHULKER_SLOTS = 27;
const isShulker = (name) => /(^|_)shulker_box$/.test(String(name || ''));

/**
 * 界伏盒物品裡裝了什麼：[{ name, count }]。空盒回傳 []，讀不懂回傳 null。
 * @param {{name: string, nbt?: any}} item
 */
function shulkerContents(item) {
    if (!item || !isShulker(item.name)) return null;
    if (!item.nbt) return [];
    try {
        const data = nbt.simplify(item.nbt);
        const list = data && data.BlockEntityTag && data.BlockEntityTag.Items;
        if (!list) return [];
        return list.map((entry) => ({ name: String(entry.id || '').replace(/^minecraft:/, ''), count: Number(entry.Count) || 0 }));
    } catch {
        return null;
    }
}

const isEmptyShulker = (item) => isShulker(item && item.name) && Array.isArray(shulkerContents(item)) && shulkerContents(item).length === 0;

/**
 * 這個界伏盒還能再裝幾個 name（每疊 stackSize）。混了別的東西、或讀不懂內容的，回傳 0（不碰）。
 * @param {Array<{name: string, count: number}>|null} contents
 */
function shulkerRoom(contents, name, stackSize) {
    if (!Array.isArray(contents) || contents.some((entry) => entry.name !== name)) return 0;
    const partialRoom = contents.reduce((sum, entry) => sum + Math.max(0, stackSize - entry.count), 0);
    return (SHULKER_SLOTS - contents.length) * stackSize + partialRoom;
}

/** 這個界伏盒只裝了 name（至少一個）。 */
function holdsOnly(item, name) {
    const contents = shulkerContents(item);
    return Array.isArray(contents) && contents.length > 0 && contents.every((entry) => entry.name === name);
}

/**
 * 一個物品的 LOG 寫法：界伏盒列出裡面裝什麼（同種合併，最多 maxKinds 種，多的寫「…還有 N 種」），空盒寫「（空）」；
 * 其他物品是「中文名×數量」。
 * 例：界伏盒（終界石×1728）、紅色界伏盒（鵝卵石×64、泥土×32…還有 3 種）、界伏盒（空）、紅石粉×64
 */
function describeItem(item, { maxKinds = 5, zhName = (id) => require('../core/itemNames').zhName(id) } = {}) {
    if (!item) return '';
    if (!isShulker(item.name)) return `${zhName(item.name)}×${item.count}`;
    const contents = shulkerContents(item);
    const box = zhName(item.name);
    if (contents === null) return `${box}（讀不到內容）`;
    if (contents.length === 0) return `${box}（空）`;
    const totals = new Map();
    for (const entry of contents) totals.set(entry.name, (totals.get(entry.name) || 0) + entry.count);
    const kinds = [...totals].sort((a, b) => b[1] - a[1]);
    const shown = kinds.slice(0, maxKinds).map(([name, count]) => `${zhName(name)}×${count}`).join('、');
    const more = kinds.length > maxKinds ? `…還有 ${kinds.length - maxKinds} 種` : '';
    return `${box}（${shown}${more}）`;
}

/** 一堆物品的 LOG 寫法：一般物品同種合併成「中文名×總數」，界伏盒一個一個列出內容。 */
function describeItems(items, options = {}) {
    const zhName = options.zhName || ((id) => require('../core/itemNames').zhName(id));
    const totals = new Map();
    const boxes = [];
    for (const item of items) {
        if (isShulker(item.name)) boxes.push(describeItem(item, { ...options, zhName }));
        else totals.set(item.name, (totals.get(item.name) || 0) + item.count);
    }
    const parts = [...totals].map(([name, count]) => `${zhName(name)}×${count}`);
    return [...parts, ...boxes].join('、') || '（沒有）';
}

module.exports = { SHULKER_SLOTS, isShulker, shulkerContents, isEmptyShulker, shulkerRoom, holdsOnly, describeItem, describeItems };
