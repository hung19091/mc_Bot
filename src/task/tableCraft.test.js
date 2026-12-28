const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { EventEmitter } = require('events');
const { craftInTable, planGrid, batchSize, TABLE_CRAFT_CONFIG } = require('./tableCraft');

// 測試裡不用真的等 0.3 秒安靜
TABLE_CRAFT_CONFIG.syncQuietMs = 5;
TABLE_CRAFT_CONFIG.syncPollMs = 1;

const COBBLE = registry.itemsByName.cobblestone.id;
const FURNACE = registry.itemsByName.furnace.id;
const C = { id: COBBLE };
const E = { id: -1 };
const FURNACE_RECIPE = { requiresTable: true, inShape: [[C, C, C], [C, E, C], [C, C, C]], result: { id: FURNACE, count: 1 } };

/**
 * 假伺服器：照原版規則處理 window_click 封包（一般點、右鍵、Shift 點、拖曳平均分），
 * 視窗內容就是伺服器的狀態；_syncWindow 馬上完成。BOT 那邊不做任何本地預測。
 * @param {object} spec grid：合成格、start/end：背包範圍、recipe：{ slots, ingredient, result, perCraft }
 */
function createServer({ grid, start, end, recipe, stacks, windowId }) {
    const item = (type, count) => ({ type, count, stackSize: 64, name: String(type) });
    const slots = new Array(end + 1).fill(null); // 伺服器的狀態
    stacks.forEach((n, i) => { slots[start + i] = item(recipe.ingredient, n); });
    const server = { selectedItem: null, stateId: 1 };
    const copy = (it) => (it ? { ...it } : null);
    // BOT 看到的視窗：只在收到 window_items 時才更新（像 mineflayer）
    const window = { id: windowId, type: windowId === 0 ? undefined : 'minecraft:crafting', slots: slots.map(copy), selectedItem: null, inventoryStart: start, inventoryEnd: end };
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
        const cursor = server.selectedItem;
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
                if (cursor.count === 0) server.selectedItem = null;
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
            if (cursor.count === 0) server.selectedItem = null;
        } else {
            [slots[slot], server.selectedItem] = [cursor, slots[slot]];
        }
        refresh();
    };
    const client = new EventEmitter();
    // BOT 這邊（像 mineflayer）：收到完整內容就整個換掉
    client.on('window_items', (packet) => {
        window.slots = packet.items.map(copy);
        window.selectedItem = copy(packet.carried);
    });
    // 伺服器回的封包照順序、延遲一點送達；每處理一下點擊就回一份當下的完整快照（版本號對不上時就是這樣）。
    // 同一段點擊的回應排在一起、一次照順序送出：不能每個封包各排一個計時器，
    // Windows 的計時器誤差約 15 毫秒，封包之間的空檔會比測試的「安靜 5 毫秒」長，BOT 就拿到點到一半的內容（測試隨機失敗）
    let queue = [];
    const flush = () => { const packets = queue; queue = []; for (const p of packets) client.emit('window_items', p); };
    const sendSnapshot = () => {
        server.stateId += 1;
        queue.push({ windowId: window.id, stateId: server.stateId, items: slots.map(copy), carried: copy(server.selectedItem) });
        if (queue.length === 1) setTimeout(flush, 2);
    };
    client.write = (name, packet) => {
        if (name !== 'window_click') return;
        if (packet.stateId !== -1) handle(packet);
        sendSnapshot();
    };
    const bot = {
        inventory: window,
        currentWindow: windowId === 0 ? null : window,
        _client: client,
        closeWindow: () => {}
    };
    const count = (type) => slots.slice(start, end).filter((it) => it && it.type === type).reduce((n, it) => n + it.count, 0);
    return { bot, window, count, slots };
}

const tableServer = (...stacks) => createServer({
    grid: [1, 2, 3, 4, 5, 6, 7, 8, 9], start: 10, end: 46, windowId: 3, stacks,
    recipe: { slots: [1, 2, 3, 4, 6, 7, 8, 9], ingredient: COBBLE, result: FURNACE, perCraft: 1 }
});

test('planGrid：熔爐在 3×3 擺一圈、中間空著', () => {
    assert.deepStrictEqual(planGrid(FURNACE_RECIPE).map((p) => p.slot), [1, 2, 3, 4, 6, 7, 8, 9]);
});

test('craftInTable：零散的小疊（每疊不夠每格分一個）用右鍵補', async () => {
    const { bot, window, count } = tableServer(5, 5, 6);
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 2);
    assert.strictEqual(count(COBBLE), 0);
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

test('craftInTable：伺服器重開了工作台視窗，改用現在開著的那個繼續做', async () => {
    const stale = tableServer(64);                       // 舊視窗：BOT 一開始拿到的
    const live = tableServer(64, 64, 64, 64, 64, 64, 64, 64); // 伺服器現在開著的
    live.bot.currentWindow = live.window;
    assert.strictEqual(await craftInTable(live.bot, FURNACE_RECIPE, stale.window), 64);
    assert.strictEqual(live.count(FURNACE), 64);
});

test('craftInTable：視窗被關掉就停，原因寫清楚', async () => {
    const { getLastCraftFailure } = require('./tableCraft');
    const { bot, window } = tableServer(64);
    bot.currentWindow = null;
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 0);
    assert.match(getLastCraftFailure(), /被關掉/);
});

test('craftInTable：擺完結果格沒出現，失敗訊息寫出配方擺法和合成格實際放了什麼', async () => {
    const { getLastCraftFailure } = require('./tableCraft');
    const { bot, window } = tableServer(64);
    bot.registry = registry;
    // 伺服器不認這個配方：擺成 3×3 全滿（中間也放），結果格永遠不會出現
    const wrong = { requiresTable: true, inShape: [[C, C, C], [C, C, C], [C, C, C]], result: { id: FURNACE, count: 1 } };
    assert.strictEqual(await craftInTable(bot, wrong, window), 0);
    const text = getLastCraftFailure();
    assert.match(text, /擺完材料，結果格沒出現/);
    assert.match(text, /配方擺法 1:cobblestone/);
    assert.match(text, /合成格實際 1:/);
    assert.match(text, /背包材料 cobblestone×/);
});

test('batchSize：不能疊的材料（弓）一格只放得下 1 個，一批就只做 1 份', () => {
    const BOW = registry.itemsByName.bow.id;
    const slots = new Array(47).fill(null);
    for (let i = 0; i < 10; i++) slots[10 + i] = { type: BOW, count: 1, stackSize: 1 };
    slots[20] = { type: COBBLE, count: 64, stackSize: 64 };
    slots[21] = { type: COBBLE, count: 64, stackSize: 64 };
    const layout = { window: { slots }, start: 10, end: 46 };
    const placements = [1, 2, 3, 4, 6, 7, 9].map((slot) => ({ slot, id: COBBLE })).concat([{ slot: 5, id: BOW }]);
    assert.strictEqual(batchSize(layout, placements), 1);
    assert.strictEqual(batchSize(layout, placements.filter((p) => p.id === COBBLE)), 18); // 只有鵝卵石：128 ÷ 7 格
});
