const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { isMature, findTarget } = require('./harvest');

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

test('findTarget：跳過長在終界石上的根部與未成熟的花，由高往低採', () => {
    // 一株歌萊：終界石 y0、根部 y1、莖 y2、成熟的花 y3；旁邊一朵還在長的花 y3
    const world = new Map([
        ['0,0,0', blockAtAge('end_stone', 0)],
        ['0,1,0', blockAtAge('chorus_plant', 0)],
        ['0,2,0', blockAtAge('chorus_plant', 0)],
        ['0,3,0', blockAtAge('chorus_flower', 5)],
        ['1,2,0', blockAtAge('chorus_plant', 0)],
        ['1,3,0', blockAtAge('chorus_flower', 2)]
    ]);
    const bot = {
        registry,
        entity: { position: new Vec3(2.5, 1, 0.5), eyeHeight: 1.62 },
        blockAt(position) {
            const block = world.get(`${position.x},${position.y},${position.z}`);
            if (!block) return null;
            block.position = position;
            return block;
        },
        findBlocks: () => [...world.keys()]
            .map((key) => new Vec3(...key.split(',').map(Number)))
            .filter((position) => world.get(position.toString().replace(/[()\s]/g, '')).name.startsWith('chorus'))
    };
    const options = { ids: [], radius: 12, mature: true, notOn: new Set(['end_stone']), origin: new Vec3(0, 1, 0), skipped: new Map() };

    const picked = [];
    for (let i = 0; i < 4; i++) {
        const target = findTarget(bot, options);
        if (!target) break;
        picked.push(`${target.name}@${target.position.y}`);
        options.skipped.set(target.position.toString(), Date.now() + 60000);
    }
    // 不含根部（0,1,0）與 age 2 的花
    assert.deepStrictEqual(picked, ['chorus_flower@3', 'chorus_plant@2', 'chorus_plant@2']);
});

test('findTarget：fixed 定點採集只挑夠得到的，不管成熟；夠不到的不會選（不走過去）', () => {
    const world = new Map([
        ['0,1,0', blockAtAge('potatoes', 2)],  // 腳邊，未成熟
        ['9,1,0', blockAtAge('potatoes', 7)]   // 太遠，成熟
    ]);
    const bot = {
        registry,
        entity: { position: new Vec3(1.5, 1, 0.5), eyeHeight: 1.62 },
        blockAt(position) {
            const block = world.get(`${position.x},${position.y},${position.z}`);
            if (!block) return null;
            block.position = position;
            return block;
        },
        findBlocks: () => [...world.keys()].map((key) => new Vec3(...key.split(',').map(Number)))
    };
    const options = { ids: [], radius: 12, mature: false, notOn: new Set(), origin: new Vec3(1, 1, 0), skipped: new Map(), fixed: true };

    assert.strictEqual(findTarget(bot, options).position.x, 0);
    options.skipped.set(new Vec3(0, 1, 0).toString(), Date.now() + 1000);
    assert.strictEqual(findTarget(bot, options), null); // 只剩遠的那格，定點採集不選
    assert.strictEqual(findTarget(bot, { ...options, fixed: false }).position.x, 9);
});
