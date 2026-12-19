const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { craftInInventory, planGrid, INVENTORY_CRAFT_CONFIG } = require('./inventoryCraft');

const BASALT = registry.itemsByName.basalt.id;
const POLISHED = registry.itemsByName.polished_basalt.id;
const RECIPE = {
    requiresTable: false,
    inShape: [[{ id: BASALT }, { id: BASALT }], [{ id: BASALT }, { id: BASALT }]],
    result: { id: POLISHED, count: 4 }
};

/**
 * 假背包：照原版規則處理左鍵、右鍵、Shift 點；合成格擺滿 4 個玄武岩就在結果格放磨製玄武岩。
 * 合成格的點擊永遠不「回應」（模擬伺服器結果格沒變就不回傳），用來確認不會卡住。
 */
function createBot(...basaltStacks) {
    const item = (type, count) => ({ type, count, stackSize: 64 });
    const slots = new Array(46).fill(null);
    basaltStacks.forEach((n, i) => { slots[9 + i] = item(BASALT, n); });
    const inventory = { slots, selectedItem: null };
    const refreshResult = () => {
        const full = [1, 2, 3, 4].every((s) => slots[s] && slots[s].type === BASALT);
        slots[0] = full ? item(POLISHED, 4) : null;
    };
    const putIntoInventory = (moving) => {
        for (let s = 9; s <= 44 && moving.count > 0; s++) {
            if (slots[s] && slots[s].type === moving.type) {
                const add = Math.min(64 - slots[s].count, moving.count);
                slots[s].count += add; moving.count -= add;
            }
        }
        for (let s = 9; s <= 44 && moving.count > 0; s++) {
            if (!slots[s]) { slots[s] = item(moving.type, moving.count); moving.count = 0; }
        }
    };
    return {
        inventory,
        currentWindow: null,
        clickWindow(slot, button, mode) {
            const here = slots[slot];
            if (mode === 1) {
                if (slot === 0 && here) {
                    // Shift 點結果格：合成格每格有幾個就連做幾份
                    const times = Math.min(...[1, 2, 3, 4].map((s) => slots[s].count));
                    for (const s of [1, 2, 3, 4]) { slots[s].count -= times; if (slots[s].count === 0) slots[s] = null; }
                    putIntoInventory({ type: POLISHED, count: 4 * times });
                } else if (here) { putIntoInventory({ ...here }); slots[slot] = null; }
            } else if (button === 1 && inventory.selectedItem) {
                if (!here) slots[slot] = item(inventory.selectedItem.type, 0);
                slots[slot].count += 1;
                inventory.selectedItem.count -= 1;
                if (inventory.selectedItem.count === 0) inventory.selectedItem = null;
            } else {
                [slots[slot], inventory.selectedItem] = [inventory.selectedItem, here];
            }
            refreshResult();
            return slot >= 0 && slot <= 4 && mode !== 1 ? new Promise(() => {}) : Promise.resolve();
        }
    };
}

const count = (bot, type) => bot.inventory.slots.slice(9).filter((it) => it && it.type === type).reduce((n, it) => n + it.count, 0);

test('planGrid：2×2 配方擺 1–4 格；要工作台的不處理', () => {
    assert.deepStrictEqual(planGrid(RECIPE).map((p) => p.slot), [1, 2, 3, 4]);
    assert.strictEqual(planGrid({ ...RECIPE, requiresTable: true }), null);
});

function fastClicks() {
    const saved = { ...INVENTORY_CRAFT_CONFIG };
    INVENTORY_CRAFT_CONFIG.clickWaitMs = 2;
    INVENTORY_CRAFT_CONFIG.rightClickGapMs = 0;
    return () => Object.assign(INVENTORY_CRAFT_CONFIG, saved);
}

test('craftInInventory：四組玄武岩整組放進合成格，一次做 64 份', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(64, 64, 64, 64);
        assert.strictEqual(await craftInInventory(bot, RECIPE), 64);
        assert.strictEqual(count(bot, BASALT), 0);
        assert.strictEqual(count(bot, POLISHED), 256);
    } finally {
        restore();
    }
});

test('craftInInventory：不足四組時右鍵平均分，伺服器不回應合成格也不會卡住', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(9);
        assert.strictEqual(await craftInInventory(bot, RECIPE), 2); // 9 個 → 每格 2 個
        assert.strictEqual(count(bot, BASALT), 1);
        assert.strictEqual(count(bot, POLISHED), 8);
        assert.ok([1, 2, 3, 4].every((s) => !bot.inventory.slots[s]));
        assert.strictEqual(bot.inventory.selectedItem, null);
    } finally {
        restore();
    }
});

test('craftInInventory：三組加一些也能做，多放的收回背包', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(64, 64, 64, 30); // 222 個 → 每格 55 個
        assert.strictEqual(await craftInInventory(bot, RECIPE), 55);
        assert.strictEqual(count(bot, BASALT), 2);
        assert.strictEqual(count(bot, POLISHED), 220);
        assert.ok([1, 2, 3, 4].every((s) => !bot.inventory.slots[s]));
    } finally {
        restore();
    }
});

test('craftInInventory：材料不夠回傳 0，背包不變', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(3);
        assert.strictEqual(await craftInInventory(bot, RECIPE), 0);
        assert.strictEqual(count(bot, BASALT), 3);
        assert.ok([1, 2, 3, 4].every((s) => !bot.inventory.slots[s]));
    } finally {
        restore();
    }
});

// ── 工作台 3×3（隨身工作台打開的視窗）──
const { craftInTable } = require('./inventoryCraft');
const COBBLE = registry.itemsByName.cobblestone.id;
const FURNACE = registry.itemsByName.furnace.id;
const C = { id: COBBLE };
const E = { id: -1 };
const FURNACE_RECIPE = { requiresTable: true, inShape: [[C, C, C], [C, E, C], [C, C, C]], result: { id: FURNACE, count: 1 } };
const RING = [1, 2, 3, 4, 6, 7, 8, 9];

/** 假工作台視窗：0 結果格、1–9 合成格、10–45 背包；擺成熔爐的圈就出熔爐。 */
function createTableBot(...cobbleStacks) {
    const item = (type, count) => ({ type, count, stackSize: 64 });
    const slots = new Array(46).fill(null);
    cobbleStacks.forEach((n, i) => { slots[10 + i] = item(COBBLE, n); });
    const window = { slots, selectedItem: null, inventoryStart: 10, inventoryEnd: 46 };
    const refresh = () => {
        const ring = RING.every((s) => slots[s] && slots[s].type === COBBLE) && !slots[5];
        slots[0] = ring ? item(FURNACE, 1) : null;
    };
    const store = (moving) => {
        for (let s = 10; s < 46 && moving.count > 0; s++) {
            if (slots[s] && slots[s].type === moving.type) {
                const add = Math.min(64 - slots[s].count, moving.count);
                slots[s].count += add; moving.count -= add;
            }
        }
        for (let s = 10; s < 46 && moving.count > 0; s++) {
            if (!slots[s]) { slots[s] = item(moving.type, moving.count); moving.count = 0; }
        }
    };
    const bot = {
        currentWindow: window,
        clickWindow(slot, button, mode) {
            const here = slots[slot];
            if (mode === 1) {
                if (slot === 0 && here) {
                    const times = Math.min(...RING.map((s) => slots[s].count));
                    for (const s of RING) { slots[s].count -= times; if (slots[s].count === 0) slots[s] = null; }
                    store({ type: FURNACE, count: times });
                } else if (here) { store({ ...here }); slots[slot] = null; }
            } else if (button === 1 && window.selectedItem) {
                if (!here) slots[slot] = item(window.selectedItem.type, 0);
                slots[slot].count += 1;
                window.selectedItem.count -= 1;
                if (window.selectedItem.count === 0) window.selectedItem = null;
            } else {
                [slots[slot], window.selectedItem] = [window.selectedItem, here];
            }
            refresh();
            return slot >= 0 && slot <= 9 && mode !== 1 ? new Promise(() => {}) : Promise.resolve();
        }
    };
    return { bot, window };
}

const countIn = (window, type) => window.slots.slice(10).filter((it) => it && it.type === type).reduce((n, it) => n + it.count, 0);

test('planGrid：熔爐在 3×3 擺一圈、中間空著；背包 2×2 放不下', () => {
    assert.deepStrictEqual(planGrid(FURNACE_RECIPE, 3).map((p) => p.slot), RING);
    assert.strictEqual(planGrid(FURNACE_RECIPE, 2), null);
});

test('craftInTable：鵝卵石 8 組一次做 64 個熔爐；剩下的再做一批', async () => {
    const restore = fastClicks();
    try {
        const { bot, window } = createTableBot(64, 64, 64, 64, 64, 64, 64, 64, 20);
        const made = await craftInTable(bot, FURNACE_RECIPE, window);
        assert.strictEqual(made, 66); // 第一批 64，剩 20 個再做 2 個
        assert.strictEqual(countIn(window, FURNACE), 66);
        assert.strictEqual(countIn(window, COBBLE), 4);
        assert.ok(RING.every((s) => !window.slots[s]));
    } finally {
        restore();
    }
});

test('craftInTable：不到 8 個鵝卵石就不做', async () => {
    const { bot, window } = createTableBot(7);
    assert.strictEqual(await craftInTable(bot, FURNACE_RECIPE, window), 0);
    assert.strictEqual(countIn(window, COBBLE), 7);
});
