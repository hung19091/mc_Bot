const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registry = require('prismarine-registry')('1.20.4');
const { craftInInventory, INVENTORY_CRAFT_CONFIG } = require('./inventoryCraft');
const { installRecipeBook, placeWithRecipeBook, recipeIdOf, resetRecipeBookState, RECIPE_BOOK_CONFIG } = require('./recipeBook');

const BASALT = registry.itemsByName.basalt.id;
const POLISHED = registry.itemsByName.polished_basalt.id;
const RECIPE = { result: { id: POLISHED, count: 4 }, inShape: [[{ id: BASALT }, { id: BASALT }], [{ id: BASALT }, { id: BASALT }]] };

/**
 * 假背包＋假伺服器：照原版處理左鍵、右鍵、Shift 點；book 決定收到合成書封包時怎麼回：
 * 'place' 從背包擺滿合成格、'ghost' 回 craft_recipe_response（材料不夠）、'ignore' 不理。
 */
function createBot(book, ...stacks) {
    const item = (type, count) => ({ type, count, stackSize: 64, name: registry.items[type].name });
    const slots = new Array(46).fill(null);
    stacks.forEach((n, i) => { slots[9 + i] = item(BASALT, n); });
    const inventory = { slots, selectedItem: null };
    const client = new EventEmitter();
    const writes = [];
    const refreshResult = () => {
        slots[0] = [1, 2, 3, 4].every((s) => slots[s] && slots[s].type === BASALT) ? item(POLISHED, 4) : null;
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
    const takeFromInventory = (n) => {
        let left = n;
        for (let s = 9; s <= 44 && left > 0; s++) {
            if (slots[s] && slots[s].type === BASALT) {
                const take = Math.min(slots[s].count, left);
                slots[s].count -= take; left -= take;
                if (slots[s].count === 0) slots[s] = null;
            }
        }
        return n - left;
    };
    client.write = (name, packet) => {
        writes.push({ name, packet });
        if (name !== 'craft_recipe_request') return;
        setTimeout(() => {
            if (book === 'ghost') return client.emit('craft_recipe_response', { windowId: packet.windowId, recipe: packet.recipe });
            if (book !== 'place') return;
            const total = slots.slice(9, 45).filter((it) => it && it.type === BASALT).reduce((n, it) => n + it.count, 0);
            const per = Math.min(64, Math.floor(total / 4));
            for (const s of [1, 2, 3, 4]) { takeFromInventory(per); slots[s] = item(BASALT, per); client.emit('set_slot', { windowId: 0, slot: s }); }
            refreshResult();
            client.emit('set_slot', { windowId: 0, slot: 0 });
        }, 5);
    };
    const clicks = [];
    const bot = {
        registry,
        inventory,
        currentWindow: null,
        _client: client,
        clickWindow(slot, button, mode) {
            clicks.push({ slot, button, mode });
            const here = slots[slot];
            if (mode === 1) {
                if (slot === 0 && here) {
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
            return Promise.resolve();
        }
    };
    return { bot, client, writes, clicks };
}

const count = (bot, type) => bot.inventory.slots.slice(9).filter((it) => it && it.type === type).reduce((n, it) => n + it.count, 0);

function fast(t) {
    const saved = { ...RECIPE_BOOK_CONFIG };
    const savedInv = { ...INVENTORY_CRAFT_CONFIG };
    Object.assign(RECIPE_BOOK_CONFIG, { waitMs: 150, quietMs: 5, pollMs: 2 });
    Object.assign(INVENTORY_CRAFT_CONFIG, { clickWaitMs: 1, resultWaitMs: 100, rightClickGapMs: 0, settleQuietMs: 5, settleMaxMs: 50 });
    const log = t.mock.method(console, 'log', () => {});
    resetRecipeBookState();
    t.after(() => { Object.assign(RECIPE_BOOK_CONFIG, saved); Object.assign(INVENTORY_CRAFT_CONFIG, savedInv); });
    return log;
}

test('recipeIdOf：配方 id 跟成品同名', () => {
    assert.equal(recipeIdOf({ registry }, RECIPE), 'minecraft:polished_basalt');
});

test('合成書：伺服器擺好材料，不用自己點合成格，一次做 64 份；第一次成功印一行', async (t) => {
    const log = fast(t);
    const { bot, writes, clicks } = createBot('place', 64, 64, 64, 64);
    assert.equal(await craftInInventory(bot, RECIPE), 64);
    assert.equal(count(bot, POLISHED), 256);
    assert.deepEqual(writes.filter((w) => w.name === 'craft_recipe_request').map((w) => w.packet), [{ windowId: 0, recipe: 'minecraft:polished_basalt', makeAll: true }]);
    assert.ok(clicks.every((c) => !(c.mode === 0 && c.slot >= 1 && c.slot <= 4)), '合成格不該有一般點擊');
    assert.ok(log.mock.calls.some((c) => /用合成書擺好材料/.test(c.arguments[0])));
});

test('合成書：伺服器說材料不夠（虛影），印原因、改用舊方法照樣做好', async (t) => {
    const log = fast(t);
    const { bot } = createBot('ghost', 64, 64, 64, 64);
    assert.equal(await craftInInventory(bot, RECIPE), 64);
    assert.ok(log.mock.calls.some((c) => /合成書擺材料失敗：伺服器說材料不夠.*改用舊方法/.test(c.arguments[0])));
});

test('合成書：伺服器不理，等一下就改用舊方法；連續失敗 3 次這次開機不再送', async (t) => {
    fast(t);
    for (let i = 0; i < 4; i++) {
        const { bot, writes } = createBot('ignore', 8, 8);
        assert.equal(await craftInInventory(bot, RECIPE), 4);
        assert.equal(writes.filter((w) => w.name === 'craft_recipe_request').length, i < 3 ? 1 : 0, `第 ${i + 1} 次`);
    }
});

test('合成書：伺服器傳來的解鎖清單沒有這個配方就不送，直接走舊方法', async (t) => {
    fast(t);
    const { bot, client, writes } = createBot('place', 64, 64, 64, 64);
    installRecipeBook(bot);
    client.emit('unlock_recipes', { action: 0, recipes1: ['minecraft:stick'], recipes2: [] });
    const result = await placeWithRecipeBook(bot, RECIPE, { windowId: 0, slots: () => bot.inventory.slots, grid: [1, 2, 3, 4] });
    assert.equal(result.skipped, true);
    assert.equal(writes.length, 0);
    client.emit('unlock_recipes', { action: 1, recipes1: ['minecraft:polished_basalt'] });
    assert.equal(await craftInInventory(bot, RECIPE), 64);
    assert.equal(writes.filter((w) => w.name === 'craft_recipe_request').length, 1);
});
