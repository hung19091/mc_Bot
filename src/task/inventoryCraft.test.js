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
    let bot = null;
    const refreshResult = () => {
        const full = !(bot && bot.noResult) && [1, 2, 3, 4].every((s) => slots[s] && slots[s].type === BASALT);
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
    bot = {
        inventory,
        currentWindow: null,
        clickWindow(slot, button, mode) {
            const here = slots[slot];
            if (bot.cursorSticks > 0 && mode === 0 && slot >= 9 && inventory.selectedItem) {
                // 模擬伺服器晚到的封包把「放回背包」蓋掉：游標還拿著材料
                bot.cursorSticks -= 1;
            } else if (bot.loseClickOn === slot && mode === 0 && inventory.selectedItem) {
                // 模擬點太快被伺服器重送蓋掉：這下沒放進去，手上的材料回到背包
                bot.loseClickOn = null;
                putIntoInventory({ ...inventory.selectedItem });
                inventory.selectedItem = null;
            } else if (mode === 1) {
                if (slot === 0 && here && bot.noRoom) {
                    // 背包沒空位：伺服器一份都不做
                } else if (slot === 0 && here) {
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
    return bot;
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

test('craftInInventory：結果格沒出現時記下 BOT 以為的和伺服器說的狀態', async () => {
    const { getLastInventoryCraftFailure } = require('./inventoryCraft');
    const saved = INVENTORY_CRAFT_CONFIG.resultWaitMs;
    INVENTORY_CRAFT_CONFIG.resultWaitMs = 10;
    try {
        const bot = createBot(64);
        bot.registry = registry;
        bot.inventory.slots[45] = { type: BASALT, name: 'basalt', count: 3, stackSize: 64 };
        bot.noResult = true;
        assert.strictEqual(await craftInInventory(bot, RECIPE), 0);
        const text = getLastInventoryCraftFailure();
        assert.match(text, /結果格沒出現/);
        assert.match(text, /BOT 以為：合成格/);
        assert.match(text, /伺服器說：/);
        assert.match(text, /左手 basalt×3/);
    } finally {
        INVENTORY_CRAFT_CONFIG.resultWaitMs = saved;
    }
});

test('craftInInventory：Shift 點結果格後背包成品沒變多（背包沒空位）就回傳 0，不能照合成格算成做了', async () => {
    const { getLastInventoryCraftFailure } = require('./inventoryCraft');
    const restore = fastClicks();
    try {
        const bot = createBot(64, 64, 64, 64);
        bot.noRoom = true;
        assert.strictEqual(await craftInInventory(bot, RECIPE), 0);
        assert.match(getLastInventoryCraftFailure(), /背包裡的成品沒變多（本來應該做 64 份）/);
        assert.strictEqual(count(bot, BASALT), 256); // 材料收回背包
    } finally {
        restore();
    }
});

test('craftInInventory：有一格材料沒放進去（點太快被蓋掉），確認後補放，照樣合成', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(64, 64, 64, 64, 64);
        bot.loseClickOn = 4;
        assert.strictEqual(await craftInInventory(bot, RECIPE), 64);
        assert.strictEqual(count(bot, POLISHED), 256);
    } finally {
        restore();
    }
});

test('craftInInventory：材料放回背包被蓋掉、游標還拿著（實測終界石磚），下一格前先放回背包，照樣合成', async () => {
    const restore = fastClicks();
    try {
        const bot = createBot(4);
        bot.cursorSticks = 2; // 「剩下的放回原位」和「放回背包空格」各被蓋掉一次
        assert.strictEqual(await craftInInventory(bot, RECIPE), 1);
        assert.strictEqual(count(bot, POLISHED), 4);
        assert.strictEqual(bot.inventory.selectedItem, null);
    } finally {
        restore();
    }
});
