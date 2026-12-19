const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { craftInInventory, craftInTable, planGrid } = require('./inventoryCraft');

const BASALT = registry.itemsByName.basalt.id;
const POLISHED = registry.itemsByName.polished_basalt.id;
const COBBLE = registry.itemsByName.cobblestone.id;
const FURNACE = registry.itemsByName.furnace.id;
const B = { id: BASALT };
const C = { id: COBBLE };
const E = { id: -1 };
const BASALT_RECIPE = { requiresTable: false, inShape: [[B, B], [B, B]], result: { id: POLISHED, count: 4 } };
const FURNACE_RECIPE = { requiresTable: true, inShape: [[C, C, C], [C, E, C], [C, C, C]], result: { id: FURNACE, count: 1 } };

/**
 * 假伺服器：照原版規則處理 window_click 封包（一般點、右鍵、Shift 點、拖曳平均分），
 * 視窗內容就是伺服器的狀態；_syncWindow 馬上完成。BOT 那邊不做任何本地預測。
 * @param {object} spec grid：合成格、start/end：背包範圍、recipe：{ slots, ingredient, result, perCraft }
 */
function createServer({ grid, start, end, recipe, stacks, windowId }) {
    const item = (type, count) => ({ type, count, stackSize: 64, name: String(type) });
    const slots = new Array(end + 1).fill(null);
    stacks.forEach((n, i) => { slots[start + i] = item(recipe.ingredient, n); });
    const window = { id: windowId, type: windowId === 0 ? undefined : 'minecraft:crafting', slots, selectedItem: null, inventoryStart: start, inventoryEnd: end, stateId: 1 };
    const refresh = () => {
        const ok = grid.every((s) => (recipe.slots.includes(s) ? slots[s] && slots[s].type === recipe.ingredient : !slots[s]));
        slots[0] = ok ? item(recipe.result, recipe.perCraft) : null;
    };
    const store = (moving) => {
        for (let s = start; s < end && moving.count > 0; s++) {
            if (slots[s] && slots[s].type === moving.type) {
                const add = Math.min(64 - slots[s].count, moving.count);
                slots[s].count += add; moving.count -= add;
            }
        }
        for (let s = start; s < end && moving.count > 0; s++) {
            if (!slots[s]) { slots[s] = item(moving.type, moving.count); moving.count = 0; }
        }
    };
    let drag = [];
    const handle = ({ slot, mouseButton, mode }) => {
        const cursor = window.selectedItem;
        if (mode === 5) {
            if (mouseButton === 0) drag = [];
            else if (mouseButton === 1) drag.push(slot);
            else if (mouseButton === 2 && cursor) {
                const share = Math.floor(cursor.count / drag.length);
                for (const s of drag) {
                    if (!slots[s]) slots[s] = item(cursor.type, 0);
                    const add = Math.min(share, 64 - slots[s].count);
                    slots[s].count += add; cursor.count -= add;
                }
                if (cursor.count === 0) window.selectedItem = null;
            }
        } else if (mode === 1) {
            if (slot === 0 && slots[0]) {
                const times = Math.min(...recipe.slots.map((s) => slots[s].count));
                for (const s of recipe.slots) { slots[s].count -= times; if (slots[s].count === 0) slots[s] = null; }
                store({ type: recipe.result, count: recipe.perCraft * times });
            } else if (slots[slot]) { store({ ...slots[slot] }); slots[slot] = null; }
        } else if (mouseButton === 1 && cursor) {
            if (!slots[slot]) slots[slot] = item(cursor.type, 0);
            slots[slot].count += 1; cursor.count -= 1;
            if (cursor.count === 0) window.selectedItem = null;
        } else {
            [slots[slot], window.selectedItem] = [cursor, slots[slot]];
        }
        refresh();
    };
    const bot = {
        inventory: window,
        currentWindow: windowId === 0 ? null : window,
        _client: { write: (name, packet) => { if (name === 'window_click') handle(packet); } },
        _syncWindow: async () => {},
        closeWindow: () => {}
    };
    const count = (type) => slots.slice(start, end).filter((it) => it && it.type === type).reduce((n, it) => n + it.count, 0);
    return { bot, window, count, slots };
}

const inventoryServer = (...stacks) => createServer({
    grid: [1, 2, 3, 4], start: 9, end: 45, windowId: 0, stacks,
    recipe: { slots: [1, 2, 3, 4], ingredient: BASALT, result: POLISHED, perCraft: 4 }
});
const tableServer = (...stacks) => createServer({
    grid: [1, 2, 3, 4, 5, 6, 7, 8, 9], start: 10, end: 46, windowId: 3, stacks,
    recipe: { slots: [1, 2, 3, 4, 6, 7, 8, 9], ingredient: COBBLE, result: FURNACE, perCraft: 1 }
});

test('planGrid：2×2 配方擺 1–4 格；熔爐在 3×3 擺一圈、中間空著；背包放不下 3×3', () => {
    assert.deepStrictEqual(planGrid(BASALT_RECIPE).map((p) => p.slot), [1, 2, 3, 4]);
    assert.deepStrictEqual(planGrid(FURNACE_RECIPE, 3).map((p) => p.slot), [1, 2, 3, 4, 6, 7, 8, 9]);
    assert.strictEqual(planGrid(FURNACE_RECIPE, 2), null);
});

test('craftInInventory：四組玄武岩拖曳平均分，一次做 64 份', async () => {
    const { bot, count } = inventoryServer(64, 64, 64, 64);
    assert.strictEqual(await craftInInventory(bot, BASALT_RECIPE), 64);
    assert.strictEqual(count(POLISHED), 256);
    assert.strictEqual(count(BASALT), 0);
});

test('craftInInventory：9 個玄武岩做 2 份，多的 1 個留在背包、合成格清空', async () => {
    const { bot, count, slots } = inventoryServer(9);
    assert.strictEqual(await craftInInventory(bot, BASALT_RECIPE), 2);
    assert.strictEqual(count(POLISHED), 8);
    assert.strictEqual(count(BASALT), 1);
    assert.ok([1, 2, 3, 4].every((s) => !slots[s]));
});

test('craftInInventory：三組加 30 個，每格 55 個做 55 份', async () => {
    const { bot, count } = inventoryServer(64, 64, 64, 30);
    assert.strictEqual(await craftInInventory(bot, BASALT_RECIPE), 55);
    assert.strictEqual(count(POLISHED), 220);
    assert.strictEqual(count(BASALT), 2);
});

test('craftInInventory：零散的小疊（每疊不夠每格分一個）用右鍵補', async () => {
    const { bot, count } = inventoryServer(3, 3, 2);
    assert.strictEqual(await craftInInventory(bot, BASALT_RECIPE), 2);
    assert.strictEqual(count(BASALT), 0);
});

test('craftInInventory：材料不夠回傳 0，背包不變', async () => {
    const { bot, count } = inventoryServer(3);
    assert.strictEqual(await craftInInventory(bot, BASALT_RECIPE), 0);
    assert.strictEqual(count(BASALT), 3);
});

test('craftInTable：鵝卵石 8 組一次做 64 個熔爐；剩下的再做一批', async () => {
    const { bot, window, count, slots } = tableServer(64, 64, 64, 64, 64, 64, 64, 64, 20);
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 66);
    assert.strictEqual(count(FURNACE), 66);
    assert.strictEqual(count(COBBLE), 4);
    assert.ok([1, 2, 3, 4, 5, 6, 7, 8, 9].every((s) => !slots[s]));
});

test('craftInTable：之前留在合成格的亂七八糟材料先收回再重擺（實測 33/39/33/64/64）', async () => {
    const { bot, window, count, slots } = tableServer(30);
    const put = (s, n) => { slots[s] = { type: COBBLE, count: n, stackSize: 64, name: 'c' }; };
    put(1, 33); put(2, 39); put(3, 33); put(4, 64); put(6, 64);
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 32); // 共 263 個 ÷ 8 = 32 份，剩 7 個
    assert.strictEqual(count(FURNACE), 32);
    assert.strictEqual(count(COBBLE), 7);
    assert.ok([1, 2, 3, 4, 5, 6, 7, 8, 9].every((s) => !slots[s]));
});

test('craftInTable：不到 8 個鵝卵石就不做', async () => {
    const { bot, window, count } = tableServer(7);
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 0);
    assert.strictEqual(count(COBBLE), 7);
});
