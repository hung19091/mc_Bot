const test = require('node:test');
const assert = require('node:assert');
const { isMature } = require('./harvestModule');

const registry = require('prismarine-registry')('1.20.4');
const Block = require('prismarine-block')(registry);

function blockAtAge(name, age) {
    return Block.fromStateId(registry.blocksByName[name].minStateId + age, 0);
}

test('isMature：age 到最大值才算成熟，沒有 age 的方塊一律算成熟', () => {
    assert.strictEqual(isMature(blockAtAge('chorus_flower', 5), registry), true);
    assert.strictEqual(isMature(blockAtAge('chorus_flower', 4), registry), false);
    assert.strictEqual(isMature(blockAtAge('chorus_flower', 0), registry), false);
    assert.strictEqual(isMature(blockAtAge('chorus_plant', 0), registry), true);
    assert.strictEqual(isMature(blockAtAge('potatoes', 7), registry), true);
    assert.strictEqual(isMature(blockAtAge('potatoes', 3), registry), false);
});
