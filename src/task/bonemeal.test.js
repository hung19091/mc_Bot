const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { resolveBonemealBlocks, findBonemealTarget, pickRefillChests } = require('./bonemeal');

const registry = require('prismarine-registry')('1.20.4');
const Block = require('prismarine-block')(registry);

test('bonemeal: true 代表所有樹苗；陣列裡有錯的名稱回傳 null', () => {
    const names = resolveBonemealBlocks(registry, true).map((block) => block.name);
    assert.ok(names.includes('oak_sapling'));
    assert.ok(names.includes('cherry_sapling'));
    assert.ok(names.includes('mangrove_propagule'));
    assert.ok(!names.includes('potatoes'));
    assert.deepStrictEqual(resolveBonemealBlocks(registry, ['birch_sapling']).map((block) => block.name), ['birch_sapling']);
    assert.strictEqual(resolveBonemealBlocks(registry, ['oak_saplin']), null);
    assert.strictEqual(resolveBonemealBlocks(registry, []), null);
});

test('findBonemealTarget：只挑站著搆得到的樹苗，由近到遠', () => {
    const sapling = () => Block.fromStateId(registry.blocksByName.oak_sapling.minStateId, 0);
    const world = new Map([
        ['3,0,0', sapling()],  // 搆得到，比較遠
        ['1,0,0', sapling()],  // 搆得到，最近
        ['9,0,0', sapling()]   // 太遠，站著點不到
    ]);
    const bot = {
        entity: { position: new Vec3(0.5, 0, 0.5), eyeHeight: 1.62 },
        blockAt(position) {
            const block = world.get(`${position.x},${position.y},${position.z}`);
            if (block) block.position = position;
            return block || null;
        },
        findBlocks: () => [...world.keys()].map((key) => new Vec3(...key.split(',').map(Number)))
    };

    assert.strictEqual(findBonemealTarget(bot, []).position.x, 1);
    world.delete('1,0,0');
    assert.strictEqual(findBonemealTarget(bot, []).position.x, 3);
    world.delete('3,0,0');
    assert.strictEqual(findBonemealTarget(bot, []), null);
});

test('findBonemealTarget：甜莓叢還能長的優先，長滿的排最後', () => {
    const bush = (age) => Block.fromProperties('sweet_berry_bush', { age }, 0);
    const world = new Map([
        ['1,0,0', bush(3)],  // 最近，但長滿了
        ['2,0,0', bush(1)]   // 比較遠，還能長
    ]);
    const bot = {
        entity: { position: new Vec3(0.5, 0, 0.5), eyeHeight: 1.62 },
        blockAt(position) {
            const block = world.get(`${position.x},${position.y},${position.z}`);
            if (block) block.position = position;
            return block || null;
        },
        findBlocks: () => [...world.keys()].map((key) => new Vec3(...key.split(',').map(Number)))
    };
    assert.strictEqual(findBonemealTarget(bot, []).position.x, 2);
    world.delete('2,0,0');
    assert.strictEqual(findBonemealTarget(bot, []).position.x, 1);
    assert.deepStrictEqual(resolveBonemealBlocks(registry, ['sweet_berry_bush']).map((block) => block.name), ['sweet_berry_bush']);
});

test('pickRefillChests：先翻 take 拿過的箱子再翻附近的，去掉重複，最近翻過沒骨粉的跳過', () => {
    const known = [[1, 2, 3]];
    const nearby = [[4, 5, 6], [1, 2, 3], [7, 8, 9]];
    const emptyUntil = new Map([['7,8,9', 2000], ['4,5,6', 500]]);
    assert.deepStrictEqual(pickRefillChests(known, nearby, emptyUntil, 1000), [[1, 2, 3], [4, 5, 6]]);
    assert.deepStrictEqual(pickRefillChests(known, nearby, new Map(), 1000, 2), [[1, 2, 3], [4, 5, 6]]);
});
