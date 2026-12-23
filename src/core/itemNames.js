// 物品中文名稱：讀自己電腦上遊戲的繁中語言檔（跟控制台背包畫面同一套，tools/panel/gameAssets.mjs），
// 找不到遊戲檔就只認英文 ID。給 make（合成任意物品）認物品、回覆缺什麼材料用。
const config = require('../../config');

let cache = null;

/** { 物品id: 中文名 }，第一次用到才讀（讀不到是空的）。 */
function itemNames() {
    if (cache) return cache;
    try {
        // Node 22 以後可以直接 require ESM（gameAssets.mjs 沒有 top-level await）
        const assets = require('../../tools/panel/gameAssets.mjs');
        const found = assets.findGameAssets({ litematicaDir: config.BUILD && config.BUILD.LITEMATICA_CONFIG_DIR, appData: process.env.APPDATA });
        cache = assets.loadItemNames(found.langFile);
        if (!found.langFile) console.log('ℹ️ [物品名稱] 找不到遊戲的中文語言檔，只認英文 ID');
    } catch (err) {
        console.log(`⚠️ [物品名稱] 讀中文名稱失敗，只認英文 ID：${err.message}`);
        cache = {};
    }
    return cache;
}

/** 測試用：換成指定的名稱表。 */
function setItemNames(names) {
    cache = names;
}

const zhName = (id) => itemNames()[id] || id;
/** 「紅石粉（redstone）」：有中文名就兩個都寫。 */
const fullName = (id) => (itemNames()[id] ? `${itemNames()[id]}（${id}）` : id);

/**
 * 主人打的物品名稱 → 物品 ID。先比英文 ID、再比中文全名，都沒有才找名稱裡包含這段字的。
 * @param {{itemsByName: object}} registry bot.registry（只認這個版本有的物品）
 * @param {string} query
 * @returns {{name: string}|{candidates: string[]}|{error: string}}
 */
function resolveItemName(registry, query) {
    const text = String(query || '').trim();
    if (!text) return { error: '沒有寫物品名稱' };
    const lower = text.toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_');
    const exists = (id) => Boolean(registry.itemsByName[id]);
    if (exists(lower)) return { name: lower };
    const names = itemNames();
    const exact = Object.keys(names).filter((id) => names[id] === text && exists(id));
    if (exact.length === 1) return { name: exact[0] };
    const partial = exact.length > 1 ? exact : Object.keys(registry.itemsByName)
        .filter((id) => id.includes(lower) || (names[id] && names[id].includes(text)));
    if (partial.length === 1) return { name: partial[0] };
    if (partial.length > 1) {
        // 名稱短的通常是想要的那個（「石頭」→ stone 排在「石頭磚」前面）
        const sorted = partial.sort((a, b) => zhName(a).length - zhName(b).length || a.length - b.length);
        return { candidates: sorted };
    }
    return { error: `認不得「${text}」：請打中文全名或英文 ID（例如 儲物箱 或 chest）` };
}

module.exports = { itemNames, setItemNames, zhName, fullName, resolveItemName };
