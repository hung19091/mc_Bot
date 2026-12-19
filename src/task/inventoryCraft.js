// 用合成格合成：背包的 2×2，或工作台視窗的 3×3（廢土手拿工作台 Shift + 左鍵就能打開，見 portableTable.js）。不用 mineflayer 的 bot.craft：它每點一下合成格都要等伺服器回傳「結果格」，
// 但配方還沒擺完時結果格沒變（空→空），這台伺服器不會回傳，bot.craft 就一直卡到逾時（實測「合成逾時」）。
// 這裡自己點：每一下最多等一小段就繼續，擺完再等結果格出現、Shift 點結果格收進背包。
//
// 一次做一批：每格放同樣多的材料（最多一整組 64），Shift 點結果格一次就合成那麼多份。
// 背包剛好有夠多整組時直接把整組放進去（最快）；不然用右鍵一個一個分。
const { sleep } = require('../core/utils');

const INVENTORY_CRAFT_CONFIG = {
    clickWaitMs: 150,      // 每點一下最多等伺服器回應這麼久（不等也沒關係，本地狀態已經先改好了）
    resultWaitMs: 2000,    // 擺完材料後，等結果格出現
    syncWaitMs: 2000,
    rightClickGapMs: 25,   // 右鍵分材料時每下間隔（不等伺服器，只是別一次塞太多封包）
    maxBatch: 64,          // 每格最多放幾個（一組）
    afterDigWaitMs: 600    // 剛挖完方塊點快捷欄，mineflayer 會先等一下；先等過去，點擊順序才不會亂
};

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

/** 點一下，最多等 clickWaitMs；伺服器沒回也繼續（避免卡住）。 */
async function click(bot, slot, mouseButton, mode) {
    const clicking = bot.clickWindow(slot, mouseButton, mode).catch(() => {});
    await Promise.race([clicking, sleep(INVENTORY_CRAFT_CONFIG.clickWaitMs)]);
}

/** 跟伺服器對一次整個視窗（mineflayer 4.39 才有 _syncWindow），沒有就略過。 */
async function syncWindow(bot, window) {
    if (typeof bot._syncWindow !== 'function') return;
    await Promise.race([bot._syncWindow(window).catch(() => {}), sleep(INVENTORY_CRAFT_CONFIG.syncWaitMs)]);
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

/** 合成格裡有東西（例如上次失敗留下的）就 Shift 點回背包。 */
async function clearGrid(bot, layout) {
    for (const slot of layout.grid) {
        if (layout.window.slots[slot]) await click(bot, slot, 0, 1);
    }
}

/** 手上（游標）拿著東西就放回背包空格或同種的堆疊。 */
async function dropCursorIntoInventory(bot, layout) {
    const held = layout.window.selectedItem;
    if (!held) return;
    const target = layout.window.slots.findIndex((item, slot) => slot >= layout.start && slot < layout.end
        && (!item || (item.type === held.type && item.count < item.stackSize)));
    if (target >= 0) await click(bot, target, 0, 0);
}

/** 背包裡這種物品的堆疊（不含合成格、游標），大的在前。 */
function stacksOf(layout, id) {
    return layout.window.slots
        .map((item, slot) => ({ item, slot }))
        .filter(({ item, slot }) => slot >= layout.start && slot < layout.end && item && item.type === id)
        .sort((a, b) => b.item.count - a.item.count);
}

/** 這批每格放幾個：每種材料的總數 ÷ 用到的格數，取最小，最多一組。 */
function batchSize(layout, placements) {
    const uses = new Map();
    for (const { id } of placements) uses.set(id, (uses.get(id) || 0) + 1);
    let size = INVENTORY_CRAFT_CONFIG.maxBatch;
    for (const [id, needed] of uses) {
        const total = stacksOf(layout, id).reduce((sum, { item }) => sum + item.count, 0);
        size = Math.min(size, Math.floor(total / needed));
    }
    return size;
}

/**
 * 每格放 size 個。整組夠用（每格都有一疊 ≥ size 的獨立堆疊）就整疊放進去；
 * 否則拿起一疊、右鍵一個一個放。右鍵不等伺服器回應，只隔一小段時間。
 */
async function fillGrid(bot, layout, placements, size) {
    const remaining = new Map(); // 每種材料還有幾格要放
    for (const { id } of placements) remaining.set(id, (remaining.get(id) || 0) + 1);
    for (const { slot, id } of placements) {
        remaining.set(id, remaining.get(id) - 1);
        const stacks = stacksOf(layout, id);
        const total = stacks.reduce((sum, { item }) => sum + item.count, 0);
        // 整疊放進去後，剩下的還夠後面每格放 size 個，才整疊放（多放的會在合成完收回背包）
        const whole = stacks.find(({ item }) => item.count >= size && total - item.count >= size * remaining.get(id));
        if (whole) {
            await click(bot, whole.slot, 0, 0);   // 拿起整疊
            await click(bot, slot, 0, 0);         // 整疊放進合成格
            continue;
        }
        let placed = 0;
        while (placed < size) {
            const source = stacksOf(layout, id)[0];
            if (!source) return false;
            await click(bot, source.slot, 0, 0);  // 拿起一疊
            const take = Math.min(size - placed, layout.window.selectedItem ? layout.window.selectedItem.count : 0);
            for (let i = 0; i < take; i++) {
                bot.clickWindow(slot, 1, 0).catch(() => {}); // 右鍵放一個；本地狀態馬上更新，不用等
                await sleep(INVENTORY_CRAFT_CONFIG.rightClickGapMs);
            }
            placed += take;
            await click(bot, source.slot, 0, 0);  // 剩下的放回原位
            await dropCursorIntoInventory(bot, layout); // 原位被自動撿到的東西佔了就找別格
            if (take === 0) return false;
        }
    }
    return true;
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
    if (bot.lastDigTime != null && Date.now() - bot.lastDigTime < INVENTORY_CRAFT_CONFIG.afterDigWaitMs) {
        await sleep(INVENTORY_CRAFT_CONFIG.afterDigWaitMs);
    }
    const { window } = layout;

    await clearGrid(bot, layout);
    await dropCursorIntoInventory(bot, layout);

    const size = batchSize(layout, placements);
    if (size < 1 || !(await fillGrid(bot, layout, placements, size))) {
        await clearGrid(bot, layout);
        await dropCursorIntoInventory(bot, layout);
        return 0;
    }

    const resultType = recipe.result.id;
    const deadline = Date.now() + INVENTORY_CRAFT_CONFIG.resultWaitMs;
    while (Date.now() < deadline && window.slots[0]?.type !== resultType) await sleep(50);
    if (window.slots[0]?.type !== resultType) {
        // 可能只是漏收結果格的更新：跟伺服器對一次再看
        await syncWindow(bot, window);
    }
    if (window.slots[0]?.type !== resultType) {
        lastFailure = describeGrid(bot, layout, placements);
        await clearGrid(bot, layout);
        await syncWindow(bot, window);
        return 0;
    }
    lastFailure = null;

    // Shift 點結果格：合成格裡每格有幾個就連做幾份，做出來的直接進背包
    const crafted = Math.min(...placements.map(({ slot }) => window.slots[slot]?.count ?? 0));
    await click(bot, 0, 0, 1);
    await clearGrid(bot, layout);  // 背包滿了做不完，或材料多放的，收回背包
    await syncWindow(bot, window);
    return crafted;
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
