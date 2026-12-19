// 用合成格合成：背包的 2×2，或工作台視窗的 3×3（廢土手拿工作台 Shift + 左鍵就能打開，見 portableTable.js）。
//
// 不用 mineflayer 的 bot.craft／clickWindow 來擺材料：它們每點一下都先在本地「預測」結果，再等伺服器回應。
// 這台伺服器在預測對的時候不回應（bot.craft 卡到「合成逾時」）；點太快、預測跟伺服器對不上時，
// 伺服器會把整個視窗重送一次，蓋掉本地預測，接下來的點擊就照錯的資料點，材料擺得亂七八糟（實測 33/39/33/64/64/空…）。
//
// 這裡改成「伺服器說了算」：直接送點擊封包、不在本地預測，每做完一段就向伺服器要一次完整的視窗內容再決定下一步。
// 擺材料用原版的拖曳平均分配：拿起一疊、按著左鍵劃過要放的格子，伺服器自己把那疊平均分好。
// 一次做一批：每格放同樣多（最多一組 64），Shift 點結果格就連做那麼多份。
const { sleep } = require('../core/utils');

const INVENTORY_CRAFT_CONFIG = {
    clickWaitMs: 150,      // equipItem 用的 click：每點一下最多等伺服器回應這麼久
    syncWaitMs: 2000,      // 向伺服器要完整視窗內容，最多等這麼久
    maxBatch: 64,          // 每格最多放幾個（一組）
    maxRightClicks: 512,   // 拖曳分不完的零頭用右鍵一個一個放，最多放這麼多下
    afterDigWaitMs: 600    // equipItem：剛挖完方塊點快捷欄，mineflayer 會先等一下；先等過去，點擊順序才不會亂
};

// window_click 的 mode：0 一般點、1 Shift 點、5 拖曳；拖曳的 mouseButton：0 開始、1 加一格、2 結束（左鍵拖曳）
const MODE_CLICK = 0;
const MODE_SHIFT = 1;
const MODE_DRAG = 5;
const OUTSIDE = -999;

/**
 * 合成格的位置：0 永遠是結果格，1 開始是合成格（一列 width 格），背包從 start 開始。
 * 背包：1 2 / 3 4，背包 9–44；工作台：1 2 3 / 4 5 6 / 7 8 9，背包 10–45。end 不含。
 */
function inventoryLayout(bot) {
    return { window: bot.inventory, width: 2, grid: [1, 2, 3, 4], start: 9, end: 45 }; // 45 是副手，不算
}

function tableLayout(window) {
    return { window, width: 3, grid: [1, 2, 3, 4, 5, 6, 7, 8, 9], start: window.inventoryStart, end: window.inventoryEnd };
}

/** 點一下（會在本地預測），最多等 clickWaitMs；伺服器沒回也繼續（避免卡住）。equipItem 用。 */
async function click(bot, slot, mouseButton, mode) {
    const clicking = bot.clickWindow(slot, mouseButton, mode).catch(() => {});
    await Promise.race([clicking, sleep(INVENTORY_CRAFT_CONFIG.clickWaitMs)]);
}

/** 跟伺服器對一次整個視窗（mineflayer 4.39 才有 _syncWindow），沒有就略過。 */
async function syncWindow(bot, window) {
    if (typeof bot._syncWindow !== 'function') return;
    await Promise.race([bot._syncWindow(window).catch(() => {}), sleep(INVENTORY_CRAFT_CONFIG.syncWaitMs)]);
}

/** 直接送點擊封包，不在本地預測（結果以伺服器為準，之後用 syncWindow 拿回來）。 */
function sendClick(bot, window, slot, mouseButton, mode) {
    bot._client.write('window_click', {
        windowId: window.id,
        stateId: window.stateId ?? 0,
        slot,
        mouseButton,
        mode,
        changedSlots: [],
        cursorItem: { present: false }
    });
}

/**
 * 配方要擺在哪幾格、擺什麼。放不進這個合成格（例如 3×3 配方用背包 2×2）回傳 null。
 * @param {number} width 合成格一列幾格：背包 2、工作台 3
 * @returns {{slot: number, id: number}[]|null}
 */
function planGrid(recipe, width = 2) {
    if (recipe.requiresTable && width < 3) return null;
    const placements = [];
    if (recipe.inShape) {
        if (recipe.inShape.length > width || recipe.inShape.some((row) => row.length > width)) return null;
        recipe.inShape.forEach((row, y) => row.forEach((ingredient, x) => {
            if (ingredient.id !== -1) placements.push({ slot: 1 + x + width * y, id: ingredient.id });
        }));
    } else if (recipe.ingredients) {
        if (recipe.ingredients.length > width * width) return null;
        recipe.ingredients.forEach((ingredient, index) => placements.push({ slot: 1 + index, id: ingredient.id }));
    }
    return placements.length > 0 ? placements : null;
}

/** 背包裡這種物品的堆疊（不含合成格、游標），大的在前。 */
function stacksOf(layout, id) {
    return layout.window.slots
        .map((item, slot) => ({ item, slot }))
        .filter(({ item, slot }) => slot >= layout.start && slot < layout.end && item && item.type === id)
        .sort((a, b) => b.item.count - a.item.count);
}

/** 背包第一個空格（沒有回傳 -1）。 */
function emptyInventorySlot(layout) {
    return layout.window.slots.findIndex((item, slot) => slot >= layout.start && slot < layout.end && !item);
}

/** 合成格裡的東西 Shift 點回背包、游標上的東西放回背包空格，然後跟伺服器對一次。 */
async function clearGrid(bot, layout) {
    const { window } = layout;
    let sent = false;
    for (const slot of layout.grid) {
        if (window.slots[slot]) { sendClick(bot, window, slot, 0, MODE_SHIFT); sent = true; }
    }
    if (window.selectedItem) {
        const empty = emptyInventorySlot(layout);
        if (empty >= 0) { sendClick(bot, window, empty, 0, MODE_CLICK); sent = true; }
    }
    if (sent) await syncWindow(bot, window);
}

/** 每種材料要放的格子：id → [格子...]。 */
function slotsById(placements) {
    const groups = new Map();
    for (const { slot, id } of placements) {
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(slot);
    }
    return groups;
}

/** 這批每格放幾個：每種材料的總數 ÷ 用到的格數，取最小，最多一組。 */
function batchSize(layout, placements) {
    let size = INVENTORY_CRAFT_CONFIG.maxBatch;
    for (const [id, slots] of slotsById(placements)) {
        const total = stacksOf(layout, id).reduce((sum, { item }) => sum + item.count, 0);
        size = Math.min(size, Math.floor(total / slots.length));
    }
    return size;
}

/**
 * 把 size 個 id 平均放進 slots：先用拖曳整疊平均分（伺服器分），分不均的零頭再用右鍵一個一個補。
 * 每拿起一疊就照伺服器最新的狀態決定，做完跟伺服器對一次。
 */
async function spreadIngredient(bot, layout, id, slots, size) {
    const { window } = layout;
    const count = (slot) => (window.slots[slot] && window.slots[slot].type === id ? window.slots[slot].count : 0);

    // ① 拖曳：一疊夠每格分到至少 1 個，就拿起來劃過所有格子，伺服器平均分，剩的放回原位
    for (const { item, slot: source } of stacksOf(layout, id)) {
        const share = Math.floor(item.count / slots.length);
        if (share < 1 || Math.min(...slots.map(count)) + share > size) continue;
        sendClick(bot, window, source, 0, MODE_CLICK);           // 拿起整疊
        sendClick(bot, window, OUTSIDE, 0, MODE_DRAG);           // 開始左鍵拖曳
        for (const target of slots) sendClick(bot, window, target, 1, MODE_DRAG);
        sendClick(bot, window, OUTSIDE, 2, MODE_DRAG);           // 放開：伺服器平均分
        sendClick(bot, window, source, 0, MODE_CLICK);           // 剩的放回原位
        await syncWindow(bot, window);
    }

    // ② 零頭：還沒到 size 的格子，拿起一疊右鍵一個一個補
    let clicks = 0;
    for (let round = 0; round < 8 && slots.some((slot) => count(slot) < size); round++) {
        const source = stacksOf(layout, id)[0];
        if (!source) break;
        let inHand = source.item.count;
        sendClick(bot, window, source.slot, 0, MODE_CLICK);      // 拿起一疊
        for (const target of slots) {
            let need = size - count(target);
            while (need > 0 && inHand > 0 && clicks < INVENTORY_CRAFT_CONFIG.maxRightClicks) {
                sendClick(bot, window, target, 1, MODE_CLICK);   // 右鍵放一個
                need -= 1; inHand -= 1; clicks += 1;
            }
        }
        sendClick(bot, window, source.slot, 0, MODE_CLICK);      // 剩的放回原位
        await syncWindow(bot, window);
    }
}

let lastFailure = null; // 最近一次結果格沒出現時，伺服器那邊合成格的樣子（除錯用）

const slotText = (item) => (item ? `${item.name}×${item.count}` : '空');

/** 合成失敗時的狀態：視窗種類、手上拿什麼、合成格每格放了什麼、結果格是什麼。 */
function describeGrid(bot, layout, placements) {
    const { window } = layout;
    const grid = layout.grid.map((slot) => `${slot}:${slotText(window.slots[slot])}`).join(' ');
    const expected = placements.map(({ slot }) => slot).join(',');
    return `視窗 ${window.type || '背包'}（id ${window.id}）；手上 ${slotText(bot.heldItem)}；`
        + `合成格 ${grid}；應該放材料的格子 ${expected}；結果格 ${slotText(window.slots[0])}`;
}

/** 最近一次合成失敗的狀態說明（沒有就是 null）。 */
const getLastCraftFailure = () => lastFailure;

/**
 * 在 layout 的合成格合成一批。回傳合成了幾份（0 = 材料不夠、配方放不進、或結果格一直沒出現；材料會收回背包）。
 */
async function craftBatch(bot, recipe, layout) {
    const placements = planGrid(recipe, layout.width);
    if (!placements) return 0;
    const { window } = layout;

    await syncWindow(bot, window);   // 從伺服器的狀態開始
    await clearGrid(bot, layout);

    const size = batchSize(layout, placements);
    if (size < 1) return 0;
    for (const [id, slots] of slotsById(placements)) await spreadIngredient(bot, layout, id, slots, size);

    // 伺服器擺好、算出結果格了沒（spreadIngredient 最後已經對過一次）
    if (window.slots[0]?.type !== recipe.result.id) await syncWindow(bot, window);
    if (window.slots[0]?.type !== recipe.result.id) {
        lastFailure = describeGrid(bot, layout, placements);
        await clearGrid(bot, layout);
        return 0;
    }
    lastFailure = null;

    // Shift 點結果格：合成格裡每格有幾個就連做幾份，做出來的直接進背包
    const crafted = Math.min(...placements.map(({ slot }) => window.slots[slot]?.count ?? 0));
    sendClick(bot, window, 0, 0, MODE_SHIFT);
    await syncWindow(bot, window);
    const left = Math.min(...placements.map(({ slot }) => window.slots[slot]?.count ?? 0));
    await clearGrid(bot, layout);    // 背包滿了做不完，或材料多放的，收回背包
    return crafted - left;
}

/**
 * 用背包 2×2 合成一批。回傳合成了幾份。
 * @param {import('mineflayer').Bot} bot
 * @param {object} recipe bot.recipesFor 給的配方
 */
async function craftInInventory(bot, recipe) {
    if (!planGrid(recipe, 2)) return 0;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    return craftBatch(bot, recipe, inventoryLayout(bot));
}

/**
 * 在已經打開的工作台視窗裡，一批接一批合成到材料不夠為止（最多 maxBatches 批）。回傳總共合成幾份。
 * 視窗開著時 bot.inventory 不會更新，所以材料數量看視窗裡的背包格；關視窗時 mineflayer 會抄回 bot.inventory。
 */
async function craftInTable(bot, recipe, window, maxBatches = 16) {
    const layout = tableLayout(window);
    let total = 0;
    for (let i = 0; i < maxBatches && bot.currentWindow === window; i++) {
        const made = await craftBatch(bot, recipe, layout);
        if (!made) break;
        total += made;
    }
    return total;
}

module.exports = { click, syncWindow, getLastCraftFailure, craftInInventory, craftInTable, craftBatch, planGrid, inventoryLayout, tableLayout, INVENTORY_CRAFT_CONFIG };
