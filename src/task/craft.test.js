const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { isInventoryFull, canCraft, describeBag } = require('./craft');

function createBot({ empty, items = [], recipes2x2 = [], recipes3x3 = [] }) {
    return {
        registry,
        inventory: { emptySlotCount: () => empty, items: () => items },
        recipesFor: (id, meta, count, withTable) => (withTable ? recipes3x3 : recipes2x2),
        recipesAll: () => [{ delta: [{ id: registry.itemsByName.basalt.id, count: -4 }, { id: registry.itemsByName.polished_basalt.id, count: 4 }] }]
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

test('describeBag：列出空格、材料數，並說還在等什麼', () => {
    const items = [{ name: 'basalt', count: 64 }, { name: 'basalt', count: 10 }];
    assert.strictEqual(describeBag(createBot({ empty: 3, items, recipes2x2: [{}] }), 'polished_basalt', true),
        '空格 3、basalt 74 個、能合成 是、→ 還有 3 格空，等滿');
    assert.strictEqual(describeBag(createBot({ empty: 0, items, recipes2x2: [{}] }), 'polished_basalt', true),
        '空格 0、basalt 74 個、能合成 是、→ 該去合成了');
    assert.strictEqual(describeBag(createBot({ empty: 0, items: [] }), 'polished_basalt', true),
        '空格 0、basalt 0 個、能合成 否、→ 材料不夠');
});
