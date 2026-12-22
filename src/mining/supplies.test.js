const test = require('node:test');
const assert = require('node:assert');
const { slotsNeededForSupplies } = require('./supplies');

test('slotsNeededForSupplies：缺的工具各 1 格，牛排放不進現有那疊才多 1 格', () => {
    const bot = (items) => ({ inventory: { items: () => items } });
    assert.strictEqual(slotsNeededForSupplies(bot([])), 3);
    assert.strictEqual(slotsNeededForSupplies(bot([{ name: 'diamond_shovel', count: 1 }, { name: 'cooked_beef', count: 10 }])), 1); // 稿子；牛排補到 64 放得進
    assert.strictEqual(slotsNeededForSupplies(bot([{ name: 'diamond_shovel', count: 1 }, { name: 'diamond_pickaxe', count: 1 }, { name: 'cooked_beef', count: 64 }])), 0);
});
