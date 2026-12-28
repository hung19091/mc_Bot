// 用工作台視窗的 3×3 合成（廢土手拿工作台 Shift + 左鍵就能打開，見 portableTable.js）。
// 背包 2×2 在 inventoryCraft.js（玄武岩實測成功的那套），兩邊分開，互不影響。
//
// 這裡不用 mineflayer 的 bot.craft／clickWindow 來擺材料：它們每點一下都先在本地「預測」結果，再等伺服器回應。
// 這台伺服器在預測對的時候不回應（bot.craft 卡到「合成逾時」）；點太快、預測跟伺服器對不上時，
// 伺服器會把整個視窗重送一次，蓋掉本地預測，接下來的點擊就照錯的資料點，材料擺得亂七八糟（實測 33/39/33/64/64/空…）。
//
// 這裡改成「伺服器說了算」：直接送點擊封包、不在本地預測，每做完一段就向伺服器要一次完整的視窗內容再決定下一步。
// 擺材料用原版的拖曳平均分配：拿起一疊、按著左鍵劃過要放的格子，伺服器自己把那疊平均分好。
// 一次做一批：每格放同樣多（最多一組 64），Shift 點結果格就連做那麼多份。
const { sleep } = require('../core/utils');
const { placeWithRecipeBook } = require('./recipeBook');

const TABLE_CRAFT_CONFIG = {
    syncWaitMs: 3000,      // 向伺服器要完整視窗內容，最多等這麼久
    syncQuietMs: 300,      // 收到完整內容後，這麼久沒有新的視窗封包才算對完
    syncPollMs: 50,
    maxBatch: 64,          // 每格最多放幾個（一組）
    maxRightClicks: 512    // 拖曳分不完的零頭用右鍵一個一個放，最多放這麼多下
};

// window_click 的 mode：0 一般點、1 Shift 點、5 拖曳；拖曳的 mouseButton：0 開始、1 加一格、2 結束（左鍵拖曳）
const MODE_CLICK = 0;
const MODE_SHIFT = 1;
const MODE_DRAG = 5;
const OUTSIDE = -999;

/** 工作台視窗的位置：0 結果格，1 2 3 / 4 5 6 / 7 8 9 合成格，背包從 inventoryStart 到 inventoryEnd（不含）。 */
function tableLayout(window) {
    return { window, width: 3, grid: [1, 2, 3, 4, 5, 6, 7, 8, 9], start: window.inventoryStart, end: window.inventoryEnd };
}

// 伺服器的視窗版本號（stateId）：每次送視窗內容都會附上，點擊時要帶最新的。
// mineflayer 有記但藏在內部，這裡自己記；帶錯的話伺服器每收到一下點擊就回一份完整內容。
const stateIds = new WeakMap(); // bot → 最新的 stateId

function trackStateId(bot) {
    if (stateIds.has(bot) || !bot._client || typeof bot._client.on !== 'function') return;
    stateIds.set(bot, 0);
    const listener = (packet) => { if (packet.stateId !== undefined) stateIds.set(bot, packet.stateId); };
    bot._client.on('window_items', listener);
    bot._client.on('set_slot', listener);
}

/**
 * 向伺服器要一次完整的視窗內容，等回應「安靜下來」才算數。
 * 不能收到第一份就停：前面的點擊若讓伺服器回過完整內容，那幾份可能還在路上，內容是點到一半的樣子
 * （實測：游標拿著 64 個、背包 0 個）。伺服器照順序處理封包，安靜下來時收到的最後一份一定是全部點完之後的。
 */
async function syncWindow(bot, window) {
    if (!bot._client || typeof bot._client.on !== 'function') return;
    let gotItems = false;
    let lastPacketAt = Date.now();
    const onItems = (packet) => { if (packet.windowId === window.id) { gotItems = true; lastPacketAt = Date.now(); } };
    const onSlot = (packet) => { if (packet.windowId === window.id) lastPacketAt = Date.now(); };
    bot._client.on('window_items', onItems);
    bot._client.on('set_slot', onSlot);
    try {
        bot._client.write('window_click', {
            windowId: window.id,
            stateId: -1,            // 不可能對的版本號：伺服器一定回完整內容
            slot: OUTSIDE,
            mouseButton: 2,         // 沒開始過的拖曳的「結束」：什麼都不會發生
            mode: MODE_DRAG,
            changedSlots: [],
            cursorItem: { present: false }
        });
        const deadline = Date.now() + TABLE_CRAFT_CONFIG.syncWaitMs;
        while (Date.now() < deadline) {
            await sleep(TABLE_CRAFT_CONFIG.syncPollMs);
            if (gotItems && Date.now() - lastPacketAt >= TABLE_CRAFT_CONFIG.syncQuietMs) break;
        }
    } finally {
        bot._client.removeListener('window_items', onItems);
        bot._client.removeListener('set_slot', onSlot);
    }
}

/** 直接送點擊封包，不在本地預測（結果以伺服器為準，之後用 syncWindow 拿回來）。 */
function sendClick(bot, window, slot, mouseButton, mode) {
    trackStateId(bot);
    bot._client.write('window_click', {
        windowId: window.id,
        stateId: stateIds.get(bot) ?? 0,
        slot,
        mouseButton,
        mode,
        changedSlots: [],
        cursorItem: { present: false }
    });
}

/**
 * 配方要擺在 3×3 的哪幾格、擺什麼。
 * @returns {{slot: number, id: number}[]|null}
 */
function planGrid(recipe, width = 3) {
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

/** 背包裡這種物品一共幾個。 */
function countInInventory(layout, id) {
    return stacksOf(layout, id).reduce((n, { item }) => n + item.count, 0);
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

/** 這批每格放幾個：每種材料的總數 ÷ 用到的格數，取最小，最多一組；不能疊的材料（弓）一格只放得下 1 個。 */
function batchSize(layout, placements) {
    let size = TABLE_CRAFT_CONFIG.maxBatch;
    for (const [id, slots] of slotsById(placements)) {
        const stacks = stacksOf(layout, id);
        const total = stacks.reduce((sum, { item }) => sum + item.count, 0);
        size = Math.min(size, Math.floor(total / slots.length), ...stacks.map(({ item }) => item.stackSize || TABLE_CRAFT_CONFIG.maxBatch));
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
            while (need > 0 && inHand > 0 && clicks < TABLE_CRAFT_CONFIG.maxRightClicks) {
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

/** 物品 id 轉名稱（看不懂就印 id）。 */
const nameOf = (bot, id) => (bot.registry && bot.registry.items[id] ? bot.registry.items[id].name : `#${id}`);

/**
 * 合成失敗時的完整狀態（都是向伺服器對過之後的資料）：原因、配方要怎麼擺、合成格實際放了什麼、
 * 結果格、游標、背包裡材料和成品各有幾個、視窗資訊。
 */
function describeGrid(bot, layout, placements, reason) {
    const { window } = layout;
    const plan = layout.grid.map((slot) => {
        const want = placements.find((p) => p.slot === slot);
        return `${slot}:${want ? nameOf(bot, want.id) : '空'}`;
    }).join(' ');
    const actual = layout.grid.map((slot) => `${slot}:${slotText(window.slots[slot])}`).join(' ');
    const ids = [...new Set(placements.map((p) => p.id))];
    const stock = ids.map((id) => `${nameOf(bot, id)}×${countInInventory(layout, id)}`).join('、');
    return `${reason}｜配方擺法 ${plan}｜合成格實際 ${actual}｜結果格 ${slotText(window.slots[0])}｜游標 ${slotText(window.selectedItem)}`
        + `｜背包材料 ${stock}｜手上 ${slotText(bot.heldItem)}｜視窗 ${window.type || '背包'} id ${window.id} stateId ${stateIds.get(bot)} 共 ${window.slots.length} 格`;
}

/** 最近一次合成失敗的狀態說明（沒有就是 null）。 */
const getLastCraftFailure = () => lastFailure;

/**
 * 在 layout 的合成格合成一批。回傳合成了幾份（0 = 材料不夠、配方放不進、或結果格一直沒出現；材料會收回背包）。
 */
async function craftBatch(bot, recipe, layout) {
    const placements = planGrid(recipe, layout.width);
    if (!placements) {
        lastFailure = `配方放不進 3×3：${JSON.stringify(recipe.inShape || recipe.ingredients)}`;
        return 0;
    }
    const { window } = layout;

    await syncWindow(bot, window);   // 從伺服器的狀態開始
    await clearGrid(bot, layout);

    const size = batchSize(layout, placements);
    if (size < 1) {
        lastFailure = describeGrid(bot, layout, placements, '視窗裡的背包材料不夠放一批');
        return 0;
    }
    // 先用合成書讓伺服器自己擺；擺不好就收回材料、照舊用拖曳分
    trackStateId(bot);
    const book = await placeWithRecipeBook(bot, recipe, { windowId: window.id, slots: () => window.slots, grid: layout.grid });
    if (!book.ok) {
        if (!book.skipped) {
            await syncWindow(bot, window);
            await clearGrid(bot, layout);
        }
        for (const [id, slots] of slotsById(placements)) await spreadIngredient(bot, layout, id, slots, size);
    }

    // 伺服器擺好、算出結果格了沒（spreadIngredient 最後已經對過一次）
    if (window.slots[0]?.type !== recipe.result.id) await syncWindow(bot, window);
    if (window.slots[0]?.type !== recipe.result.id) {
        lastFailure = describeGrid(bot, layout, placements, '擺完材料，結果格沒出現');
        await clearGrid(bot, layout);
        return 0;
    }

    // Shift 點結果格：合成格裡每格有幾個就連做幾份，做出來的直接進背包。
    // 做了幾份看背包裡成品多了多少（照伺服器的資料算）
    const resultId = recipe.result.id;
    const before = countInInventory(layout, resultId);
    sendClick(bot, window, 0, 0, MODE_SHIFT);
    await syncWindow(bot, window);
    const made = Math.max(0, countInInventory(layout, resultId) - before);
    lastFailure = made > 0 ? null : describeGrid(bot, layout, placements, `結果格有 ${nameOf(bot, resultId)}，但 Shift 點之後背包沒有多出來`);
    await clearGrid(bot, layout);    // 背包滿了做不完，或材料多放的，收回背包
    return Math.floor(made / (recipe.result.count || 1));
}

/**
 * 在已經打開的工作台視窗裡，一批接一批合成到材料不夠為止（最多 maxBatches 批）。回傳總共合成幾份。
 * 視窗開著時 bot.inventory 不會更新，所以材料數量看視窗裡的背包格；關視窗時 mineflayer 會抄回 bot.inventory。
 */
async function craftInTable(bot, recipe, window, maxBatches = 16) {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
        // 每批都用「現在開著的」工作台視窗：伺服器可能重開過，手上那個舊的已經不會更新
        const current = bot.currentWindow;
        if (!current || current.inventoryStart !== window.inventoryStart || !/crafting/.test(String(current.type))) {
            lastFailure = `工作台視窗被關掉或換成別的了（現在是 ${current ? current.type : '沒有視窗'}）`;
            break;
        }
        const made = await craftBatch(bot, recipe, tableLayout(current));
        if (!made) break;
        total += made;
    }
    return total;
}

module.exports = { craftInTable, getLastCraftFailure, planGrid, batchSize, tableLayout, TABLE_CRAFT_CONFIG };
