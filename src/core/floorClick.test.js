const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { isSafeToClick, findSafeClickBlock } = require('./floorClick');

const block = (name, hardness, position) => ({ name, hardness, boundingBox: 'block', position });

test('isSafeToClick：石頭、界伏盒、箱子、基岩可以；羊毛、地毯、玻璃、泥土、空氣不點', () => {
    for (const [name, hardness] of [['stone', 1.5], ['shulker_box', 2], ['chest', 2.5], ['bedrock', -1]]) {
        assert.ok(isSafeToClick(block(name, hardness)), name);
    }
    for (const [name, hardness] of [['black_wool', 0.8], ['white_carpet', 0.1], ['glass', 0.3], ['dirt', 0.5]]) {
        assert.ok(!isSafeToClick(block(name, hardness)), name);
    }
    assert.ok(!isSafeToClick({ name: 'air', hardness: 0, boundingBox: 'empty' }));
    assert.ok(!isSafeToClick(null));
});

test('findSafeClickBlock：腳下是羊毛就找旁邊硬的地板；整片羊毛就找旁邊的箱子；都沒有回傳 null', () => {
    const world = (extra = {}) => ({
        entity: { position: new Vec3(0.5, 26, 0.5) },
        blockAt: (p) => {
            const key = `${p.x},${p.y},${p.z}`;
            if (extra[key]) return block(extra[key][0], extra[key][1], p);
            if (p.y === 25) return block('black_wool', 0.8, p);
            return { name: 'air', hardness: 0, boundingBox: 'empty', position: p };
        }
    });
    assert.strictEqual(findSafeClickBlock(world()), null);
    assert.deepStrictEqual(findSafeClickBlock(world({ '1,25,0': ['stone', 1.5] })).position, new Vec3(1, 25, 0));
    assert.deepStrictEqual(findSafeClickBlock(world({ '-1,26,1': ['chest', 2.5] })).position, new Vec3(-1, 26, 1));
});
