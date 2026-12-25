const test = require('node:test');
const assert = require('node:assert');
const { findStored, storedList } = require('./fetch');

const ITEMS = {
    cobblestone: { pos: [0, 40, 0], zh: '鵝卵石' },
    cobbled_deepslate: { pos: [2, 40, 0], zh: '深板岩鵝卵石' },
    raw_iron: { pos: [4, 40, 0], zh: '鐵原礦' },
    iron_ore: { pos: [6, 40, 0], zh: '鐵礦' }
};

test('findStored：英文 ID、中文名完全一樣先；只有一個部分符合也行；好幾個要說；沒有要說', () => {
    assert.strictEqual(findStored(ITEMS, 'cobblestone').name, 'cobblestone');
    assert.strictEqual(findStored(ITEMS, 'minecraft:raw_iron').name, 'raw_iron');
    assert.strictEqual(findStored(ITEMS, '鵝卵石').name, 'cobblestone');   // 完全一樣，不會被「深板岩鵝卵石」搶走
    assert.strictEqual(findStored(ITEMS, '深板岩').name, 'cobbled_deepslate');
    assert.match(findStored(ITEMS, '鐵').error, /好幾種/);
    assert.match(findStored(ITEMS, '鑽石').error, /倉庫裡沒有/);
    assert.match(findStored(ITEMS, '  ').error, /沒有寫/);
});

test('storedList：控制台下拉選單用，照中文名排序', () => {
    const list = storedList({ items: ITEMS });
    assert.strictEqual(list.length, 4);
    assert.deepStrictEqual(list.find((x) => x.id === 'raw_iron'), { id: 'raw_iron', zh: '鐵原礦' });
    assert.deepStrictEqual(storedList({}), []);
});
