const test = require('node:test');
const assert = require('node:assert');
const { runInventoryAction, allowedActions, wearSlotOf } = require('./inventoryActions');

function createBot(slots) {
    const calls = [];
    const bot = {
        food: 14,
        currentWindow: null,
        registry: { foodsByName: { cooked_beef: {} } },
        inventory: { slots },
        tossStack: async (item) => { calls.push(['tossStack', item.name]); },
        toss: async (type, meta, count) => { calls.push(['toss', type, count]); },
        equip: async (item, dest) => { calls.push(['equip', item.name, dest]); },
        unequip: async (dest) => { calls.push(['unequip', dest]); },
        consume: async () => { calls.push(['consume']); bot.food = 20; }
    };
    return { bot, calls };
}

test('allowedActions／wearSlotOf：盔甲格只能丟或脫，食物才能吃，盔甲才能穿', () => {
    assert.deepStrictEqual(allowedActions({ name: 'diamond_helmet', count: 1 }, 5), ['toss', 'unequip']);
    assert.deepStrictEqual(allowedActions({ name: 'cooked_beef', count: 10 }, 9, { isFood: true }), ['toss', 'tossOne', 'hand', 'offhand', 'use']);
    assert.deepStrictEqual(allowedActions({ name: 'iron_boots', count: 1 }, 20), ['toss', 'hand', 'offhand', 'wear']);
    assert.strictEqual(wearSlotOf('elytra'), 'torso');
    assert.strictEqual(wearSlotOf('stone'), null);
});

test('runInventoryAction：丟掉、丟一個、穿上、脫下、吃', async () => {
    const slots = [];
    slots[5] = { name: 'diamond_helmet', count: 1 };
    slots[9] = { name: 'cooked_beef', count: 10, type: 7 };
    slots[10] = { name: 'iron_boots', count: 1 };
    slots[11] = { name: 'dirt', count: 64, type: 3 };
    const { bot, calls } = createBot(slots);
    assert.strictEqual((await runInventoryAction(bot, { action: 'toss', slot: 11, name: 'dirt' })).ok, true);
    assert.strictEqual((await runInventoryAction(bot, { action: 'tossOne', slot: 9 })).ok, true);
    assert.strictEqual((await runInventoryAction(bot, { action: 'wear', slot: 10 })).ok, true);
    assert.strictEqual((await runInventoryAction(bot, { action: 'unequip', slot: 5 })).ok, true);
    const eat = await runInventoryAction(bot, { action: 'use', slot: 9 });
    assert.match(eat.text, /吃了 cooked_beef（飽食度 20）/);
    assert.deepStrictEqual(calls, [
        ['tossStack', 'dirt'], ['toss', 7, 1], ['equip', 'iron_boots', 'feet'], ['unequip', 'head'],
        ['equip', 'cooked_beef', 'hand'], ['consume']
    ]);
});

test('runInventoryAction：格子變了、空格、不允許的動作、開著視窗都不做', async () => {
    const slots = [];
    slots[11] = { name: 'dirt', count: 64, type: 3 };
    const { bot, calls } = createBot(slots);
    assert.match((await runInventoryAction(bot, { action: 'toss', slot: 11, name: 'diamond' })).text, /背包剛好變了/);
    assert.match((await runInventoryAction(bot, { action: 'toss', slot: 12 })).text, /是空的/);
    assert.match((await runInventoryAction(bot, { action: 'use', slot: 11 })).text, /不能做這個動作/);
    bot.currentWindow = {};
    assert.match((await runInventoryAction(bot, { action: 'toss', slot: 11 })).text, /正在開箱子或工作台/);
    assert.deepStrictEqual(calls, []);
});
