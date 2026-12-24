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

module.exports = { SHULKER_SLOTS, isShulker, shulkerContents, isEmptyShulker, shulkerRoom, holdsOnly };
