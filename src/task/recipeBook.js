// 合成書「一鍵擺材料」：送一個 craft_recipe_request 封包，伺服器自己從背包把材料擺進合成格（makeAll＝Shift 點，擺滿一組）。
// 擺材料全由伺服器做，不會有點太快、本地預測跟伺服器對不上、材料擺錯格的問題（舊方法偶爾「游標還拿著材料、背包找不到」）。
//
// 只負責「擺材料」：擺好之後照舊等結果格、Shift 點結果格收成品。擺不好（配方沒解鎖、伺服器沒反應、材料不夠）
// 回傳失敗原因，呼叫的地方收回材料、改用舊方法（inventoryCraft.js 右鍵分、tableCraft.js 拖曳分）。
//
// 配方要在 BOT 的合成書裡解鎖才擺得了（原版：拿過材料就會解鎖）。已解鎖的配方伺服器登入時用 unlock_recipes 傳來，
// mineflayer 不記，這裡自己記（installRecipeBook 要在登入前裝好）。
const { sleep } = require('../core/utils');

const RECIPE_BOOK_CONFIG = {
    enabled: true,
    waitMs: 2000,       // 送出後等結果格出現最多這麼久
    quietMs: 300,       // 結果格出現後，這麼久沒有新的視窗封包才算擺完（伺服器一格一格送）
    pollMs: 25,
    maxFailures: 3      // 同一個配方連續失敗這麼多次，這次開機就不再用合成書（直接走舊方法）
};

const unlocked = new WeakMap();   // bot → Set('minecraft:xxx')；沒收到過清單就沒有
const failures = new Map();       // 配方 id → 連續失敗次數
const reported = new Set();       // 已經印過「合成書擺好」的配方 id（每個配方只印第一次）

/** 記下伺服器傳來的已解鎖配方（action 0 全部、1 新增、2 移除）。登入前呼叫。 */
function installRecipeBook(bot) {
    if (!bot._client || typeof bot._client.on !== 'function') return;
    bot._client.on('unlock_recipes', (packet) => {
        const list = packet.recipes1 || [];
        if (packet.action === 0) unlocked.set(bot, new Set(list));
        const set = unlocked.get(bot) || new Set();
        if (packet.action === 1) list.forEach((id) => set.add(id));
        if (packet.action === 2) list.forEach((id) => set.delete(id));
        unlocked.set(bot, set);
    });
}

/** 合成書裡的配方 id：原版大多跟成品同名（minecraft:end_stone_bricks、minecraft:repeater）。 */
function recipeIdOf(bot, recipe) {
    const item = bot.registry && bot.registry.items[recipe.result.id];
    return item ? `minecraft:${item.name}` : null;
}

/** 這個配方能不能用合成書擺：回傳 null 可以，不然回傳不用的原因（不算失敗，不印）。 */
function skipReason(bot, id) {
    if (!RECIPE_BOOK_CONFIG.enabled) return '合成書關著';
    if (!id) return '不知道配方 id';
    if ((failures.get(id) || 0) >= RECIPE_BOOK_CONFIG.maxFailures) return `連續失敗 ${RECIPE_BOOK_CONFIG.maxFailures} 次，這次開機不用`;
    const set = unlocked.get(bot);
    if (set && !set.has(id)) return '合成書裡沒解鎖這個配方';
    return null;
}

/**
 * 用合成書把一份配方的材料擺滿合成格。
 * @param {object} opts
 * @param {number} opts.windowId 背包 2×2 是 0，工作台是那個視窗的 id
 * @param {() => object[]} opts.slots 讀「現在」的格子（背包 bot.inventory.slots、工作台 window.slots）
 * @param {number[]} opts.grid 合成格的格號
 * @returns {Promise<{ok: boolean, skipped?: boolean, reason?: string}>}
 */
async function placeWithRecipeBook(bot, recipe, { windowId, slots, grid, logLabel = '合成書' }) {
    const id = recipeIdOf(bot, recipe);
    const skip = skipReason(bot, id);
    if (skip) return { ok: false, skipped: true, reason: skip };
    if (!bot._client || typeof bot._client.write !== 'function') return { ok: false, skipped: true, reason: '沒有連線' };

    let ghost = false;   // 伺服器回 craft_recipe_response＝材料不夠，只顯示虛影
    let lastPacketAt = Date.now();
    const onGhost = (packet) => { if (packet.windowId === windowId) ghost = true; };
    const onWindow = (packet) => { if (packet.windowId === windowId) lastPacketAt = Date.now(); };
    bot._client.on('craft_recipe_response', onGhost);
    bot._client.on('window_items', onWindow);
    bot._client.on('set_slot', onWindow);
    const startedAt = Date.now();
    try {
        bot._client.write('craft_recipe_request', { windowId, recipe: id, makeAll: true });
        const resultReady = () => slots()[0] && slots()[0].type === recipe.result.id;
        while (Date.now() - startedAt < RECIPE_BOOK_CONFIG.waitMs && !ghost) {
            await sleep(RECIPE_BOOK_CONFIG.pollMs);
            if (resultReady() && Date.now() - lastPacketAt >= RECIPE_BOOK_CONFIG.quietMs) break;
        }
        if (resultReady() && !ghost) {
            failures.set(id, 0);
            if (!reported.has(id)) {
                reported.add(id);
                const per = Math.min(...grid.map((slot) => slots()[slot]?.count ?? Infinity).filter(Number.isFinite));
                console.log(`📖 [${logLabel}] ${id.replace('minecraft:', '')} 用合成書擺好材料（每格 ${per} 個，花 ${Date.now() - startedAt} 毫秒；同一種之後成功不再印）`);
            }
            return { ok: true };
        }
        const count = (failures.get(id) || 0) + 1;
        failures.set(id, count);
        const reason = ghost ? '伺服器說材料不夠（只給虛影）' : `等 ${RECIPE_BOOK_CONFIG.waitMs / 1000} 秒結果格沒出現`;
        const gridText = grid.map((slot) => { const it = slots()[slot]; return it ? `${it.name}×${it.count}` : '空'; }).join(', ');
        const more = count >= RECIPE_BOOK_CONFIG.maxFailures ? `；連續 ${count} 次，這次開機改回舊方法` : '';
        console.log(`📖 [${logLabel}] ${id.replace('minecraft:', '')} 合成書擺材料失敗：${reason}，合成格 [${gridText}]，改用舊方法（第 ${count} 次${more}）`);
        return { ok: false, reason };
    } finally {
        bot._client.removeListener('craft_recipe_response', onGhost);
        bot._client.removeListener('window_items', onWindow);
        bot._client.removeListener('set_slot', onWindow);
    }
}

/** 測試用：清掉記下的失敗次數、已印過的配方。 */
function resetRecipeBookState() {
    failures.clear();
    reported.clear();
}

module.exports = { installRecipeBook, placeWithRecipeBook, recipeIdOf, resetRecipeBookState, RECIPE_BOOK_CONFIG };
