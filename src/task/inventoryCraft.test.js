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
function createBot(basaltCount) {
    const item = (type, count) => ({ type, count, stackSize: 64 });
    const slots = new Array(46).fill(null);
    slots[9] = item(BASALT, basaltCount);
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
                    for (const s of [1, 2, 3, 4]) { slots[s].count -= 1; if (slots[s].count === 0) slots[s] = null; }
                    putIntoInventory({ ...here });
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

test('craftInInventory：伺服器不回應合成格也不會卡住，4 個玄武岩變 4 個磨製玄武岩', async () => {
    const saved = INVENTORY_CRAFT_CONFIG.clickWaitMs;
    INVENTORY_CRAFT_CONFIG.clickWaitMs = 5;
    try {
        const bot = createBot(9);
        assert.strictEqual(await craftInInventory(bot, RECIPE), true);
        assert.strictEqual(count(bot, BASALT), 5);
        assert.strictEqual(count(bot, POLISHED), 4);
        assert.ok([1, 2, 3, 4].every((s) => !bot.inventory.slots[s]));
        assert.strictEqual(bot.inventory.selectedItem, null);
    } finally {
        INVENTORY_CRAFT_CONFIG.clickWaitMs = saved;
    }
});

test('craftInInventory：材料不夠回傳 false，並把放進合成格的收回背包', async () => {
    const saved = INVENTORY_CRAFT_CONFIG.clickWaitMs;
    INVENTORY_CRAFT_CONFIG.clickWaitMs = 5;
    try {
        const bot = createBot(3);
        assert.strictEqual(await craftInInventory(bot, RECIPE), false);
        assert.strictEqual(count(bot, BASALT), 3);
        assert.ok([1, 2, 3, 4].every((s) => !bot.inventory.slots[s]));
    } finally {
        INVENTORY_CRAFT_CONFIG.clickWaitMs = saved;
    }
});
