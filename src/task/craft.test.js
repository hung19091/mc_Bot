const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { isInventoryFull, canCraft } = require('./craft');

function createBot({ empty, items = [], recipes2x2 = [], recipes3x3 = [] }) {
    return {
        registry,
        inventory: { emptySlotCount: () => empty, items: () => items },
        recipesFor: (id, meta, count, withTable) => (withTable ? recipes3x3 : recipes2x2)
    };
}

test('isInventoryFull：背包沒有空格才算滿', () => {
    assert.strictEqual(isInventoryFull(createBot({ empty: 0 })), true);
    assert.strictEqual(isInventoryFull(createBot({ empty: 1 })), false);
});

test('canCraft：2×2 能合就算；3×3 要身上有工作台', () => {
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes2x2: [{}] }), 'polished_basalt'), true);
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes3x3: [{}] }), 'furnace'), false);
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes3x3: [{}], items: [{ name: 'crafting_table' }] }), 'furnace'), true);
});
