const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { isMature, hasFruit, findTarget, isUnderFeet, craftAll } = require('./harvest');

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

test('findTarget：fixed 定點採集只挑搆得到的，不管成熟；搆不到的不會選（不走過去）', () => {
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

test('isUnderFeet：站在格線上時腳下好幾格都算，旁邊的不算', () => {
    const bot = { entity: { position: new Vec3(10.2, 64, 5.5) } };
    const at = (x, y, z) => ({ position: new Vec3(x, y, z) });
    assert.strictEqual(isUnderFeet(bot, at(10, 63, 5)), true);
    assert.strictEqual(isUnderFeet(bot, at(9, 63, 5)), true);   // 身體寬 0.6，跨到左邊那格
    assert.strictEqual(isUnderFeet(bot, at(11, 63, 5)), false);
    assert.strictEqual(isUnderFeet(bot, at(10, 64, 5)), false); // 腳邊同高的不算
});

test('findTarget：maxDepth 只挖到腳下幾格深，也不挖自己踩的那格', () => {
    const stone = () => blockAtAge('end_stone', 0);
    const world = new Map([
        ['0,63,0', stone()],  // 腳下
        ['1,63,0', stone()],  // 旁邊地表（腳下 1 格深）
        ['1,62,0', stone()]   // 再深一層
    ]);
    const bot = {
        registry,
        entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
        blockAt(position) {
            const block = world.get(`${position.x},${position.y},${position.z}`);
            if (!block) return null;
            block.position = position;
            return block;
        },
        findBlocks: () => [...world.keys()].map((key) => new Vec3(...key.split(',').map(Number)))
    };
    const options = { ids: [], radius: 12, mature: false, notOn: new Set(), origin: new Vec3(0, 64, 0), skipped: new Map(), maxDepth: 1 };
    assert.strictEqual(findTarget(bot, options).position.toString(), new Vec3(1, 63, 0).toString());
    options.skipped.set(new Vec3(1, 63, 0).toString(), Date.now() + 1000);
    assert.strictEqual(findTarget(bot, options), null);
});

test('craftAll：材料夠就一份一份合成，不夠就停', async () => {
    let stones = 9;
    const bot = {
        registry,
        inventory: { items: () => [] },
        recipesFor: () => (stones >= 4 ? [{ id: 'bricks' }] : [])
    };
    const craftOnce = async () => { stones -= 4; return 1; };
    assert.strictEqual(await craftAll(bot, 'end_stone_bricks', { craftOnce }), 2);
    assert.strictEqual(stones, 1);
});

test('craftAll：3×3 配方（熔爐）身上有工作台就打開隨身工作台合成，做完關掉', async () => {
    let cobblestone = 20;
    let closed = 0;
    const table = { id: 'table-window' };
    const bot = {
        registry,
        currentWindow: null,
        inventory: { items: () => [{ name: 'crafting_table' }] },
        // 不用工作台的配方沒有；要工作台的才有
        recipesFor: (id, meta, count, withTable) => (withTable && cobblestone >= 8 ? [{ requiresTable: true }] : []),
        closeWindow: (window) => { closed += 1; if (bot.currentWindow === window) bot.currentWindow = null; }
    };
    const openTable = async () => { bot.currentWindow = table; return table; };
    const tableCraft = async (b, recipe, window) => {
        assert.strictEqual(window, table);
        const made = Math.floor(cobblestone / 8);
        cobblestone -= made * 8;
        return made;
    };
    assert.strictEqual(await craftAll(bot, 'furnace', { openTable, tableCraft }), 2);
    assert.strictEqual(cobblestone, 4);
    assert.strictEqual(closed, 1);
    assert.strictEqual(bot.currentWindow, null);
});

test('craftAll：沒有工作台就不碰 3×3 配方', async () => {
    const bot = {
        registry,
        inventory: { items: () => [] },
        recipesFor: (id, meta, count, withTable) => (withTable ? [{ requiresTable: true }] : [])
    };
    const openTable = async () => assert.fail('不該打開工作台');
    assert.strictEqual(await craftAll(bot, 'furnace', { openTable }), 0);
});

test('randomTeleport：位置有移動才回傳新中心，沒動回傳 null', async () => {
    const { randomTeleport, HARVEST_CONFIG } = require('./harvest');
    const saved = HARVEST_CONFIG.rtpWaitMs;
    HARVEST_CONFIG.rtpWaitMs = 0;
    try {
        const makeBot = (jump) => {
            const bot = {
                entity: { position: new Vec3(0.5, 64, 0.5) },
                chatted: [],
                chat(text) { this.chatted.push(text); this.entity.position = this.entity.position.offset(jump, 0, 0); },
                clearControlStates() {}, pathfinder: { stop() {} }
            };
            return bot;
        };
        const moved = makeBot(500);
        const origin = await randomTeleport(moved, '/rtp', '測試', () => true);
        assert.deepStrictEqual(moved.chatted, ['/rtp']);
        assert.strictEqual(origin.toString(), new Vec3(500, 64, 0).toString());

        assert.strictEqual(await randomTeleport(makeBot(0), '/rtp', '測試', () => true), null);
    } finally {
        HARVEST_CONFIG.rtpWaitMs = saved;
    }
});

test('hasFruit：甜莓叢 age 2 以上、螢光莓藤 berries=true 才有果實', () => {
    assert.strictEqual(hasFruit(blockAtAge('sweet_berry_bush', 1), registry), false);
    assert.strictEqual(hasFruit(blockAtAge('sweet_berry_bush', 2), registry), true);
    assert.strictEqual(hasFruit(blockAtAge('sweet_berry_bush', 3), registry), true);
    // 逐一找出 berries=true / false 的 state
    const { minStateId, maxStateId } = registry.blocksByName.cave_vines_plant;
    const states = [];
    for (let id = minStateId; id <= maxStateId; id++) states.push(Block.fromStateId(id, 0));
    assert.ok(states.some((b) => hasFruit(b, registry)));
    assert.ok(states.some((b) => !hasFruit(b, registry)));
    for (const b of states) assert.strictEqual(hasFruit(b, registry), String(b.getProperties().berries) === 'true');
});

test('hasHarvestTool：地獄石要鎬子才採得到，沒限定工具的方塊一律算有', () => {
    const { hasHarvestTool } = require('./harvest');
    const netherrack = Block.fromStateId(registry.blocksByName.netherrack.minStateId, 0);
    const potatoes = blockAtAge('potatoes', 7);
    const botWith = (...names) => ({ inventory: { items: () => names.map((name) => ({ name, type: registry.itemsByName[name].id })) } });
    assert.strictEqual(hasHarvestTool(botWith('cooked_beef', 'diamond_shovel'), netherrack), false);
    assert.strictEqual(hasHarvestTool(botWith('wooden_pickaxe'), netherrack), true);
    assert.strictEqual(hasHarvestTool(botWith(), potatoes), true);
});

test('GoalReach：站的位置伸手搆得到就算到了，不用貼到旁邊', () => {
    const { GoalReach } = require('./harvest');
    const { Vec3 } = require('vec3');
    const goal = new GoalReach(new Vec3(0, 68, 0), 4);  // 高處的歌萊株
    assert.ok(goal.isEnd({ x: 2, y: 64, z: 0 }));       // 地面、隔兩格：眼睛到得了
    assert.ok(!goal.isEnd({ x: 6, y: 64, z: 0 }));      // 太遠
    assert.ok(!goal.isEnd({ x: 0, y: 60, z: 0 }));      // 正下方但太低
    assert.strictEqual(goal.heuristic({ x: 2, y: 64, z: 0 }), 0);
    assert.ok(goal.heuristic({ x: 10, y: 64, z: 0 }) > 0);
});

test('rtpStep：連續 5 次採不到（地獄地形搆不到）而且離上次 rtp 30 秒以上就 rtp；還沒到時間就停手等，不再一格一格試', () => {
    const { rtpStep } = require('./harvest');
    const now = 1_000_000;
    assert.deepStrictEqual(rtpStep({ rtpCommand: '/rtp', failures: 5, idleSince: null, lastRtpAt: now - 31000 }, now), { action: 'rtp' });
    assert.deepStrictEqual(rtpStep({ rtpCommand: '/rtp', failures: 5, idleSince: null, lastRtpAt: now - 10000 }, now), { action: 'wait', waitMs: 20000 });
    assert.deepStrictEqual(rtpStep({ rtpCommand: '/rtp', failures: 4, idleSince: null, lastRtpAt: now - 10000 }, now), { action: 'go' });
    // 30 秒找不到可挖的也 rtp；還沒到間隔就照常找（不是失敗，不用停手）
    assert.deepStrictEqual(rtpStep({ rtpCommand: '/rtp', failures: 0, idleSince: now - 30000, lastRtpAt: now - 40000 }, now), { action: 'rtp' });
    assert.deepStrictEqual(rtpStep({ rtpCommand: '/rtp', failures: 0, idleSince: now - 30000, lastRtpAt: now - 5000 }, now), { action: 'go' });
    // 沒開 rtp 照常
    assert.deepStrictEqual(rtpStep({ rtpCommand: null, failures: 99, idleSince: null, lastRtpAt: 0 }, now), { action: 'go' });
});

test('openTableMovingAround：原地打不開就走到附近平地再試，打開就停', async () => {
    const { openTableMovingAround } = require('./harvest');
    const bot = {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [{ name: 'crafting_table', count: 1 }] }
    };
    const walked = [];
    let opens = 0;
    const open = async () => (++opens >= 3 ? { type: 'minecraft:crafting' } : null);
    const walk = async (b, p) => { walked.push(`${p.x},${p.z}`); b.entity.position = p; };
    const spots = () => [{ x: 2, y: 64, z: 0 }, { x: 0, y: 64, z: 2 }, { x: -2, y: 64, z: 0 }];
    const window = await openTableMovingAround(bot, { open, walk, spots, logLabel: '測試' });
    assert.ok(window);
    assert.strictEqual(opens, 3);
    assert.deepStrictEqual(walked, ['2,0', '0,2']);
});

test('openTableMovingAround：換了 moves 次都打不開回傳 null；身上沒工作台不亂走', async () => {
    const { openTableMovingAround } = require('./harvest');
    const bot = { entity: { position: new Vec3(0, 64, 0) }, inventory: { items: () => [{ name: 'crafting_table', count: 1 }] } };
    let walks = 0;
    const walk = async (b, p) => { walks++; b.entity.position = p; };
    const spots = () => [1, 2, 3, 4, 5].map((x) => ({ x, y: 64, z: 0 }));
    assert.strictEqual(await openTableMovingAround(bot, { open: async () => null, walk, spots, moves: 2 }), null);
    assert.strictEqual(walks, 2);
    const empty = { entity: bot.entity, inventory: { items: () => [] } };
    walks = 0;
    assert.strictEqual(await openTableMovingAround(empty, { open: async () => null, walk, spots }), null);
    assert.strictEqual(walks, 0);
});

test('entitiesOnSpot：列出跟這一格重疊的其他玩家、生物（不含自己）', () => {
    const { entitiesOnSpot } = require('./harvest');
    const self = { id: 1, position: new Vec3(0.5, 64, 0.5) };
    const bot = {
        entity: self,
        entities: {
            1: self,
            2: { id: 2, type: 'player', username: 'HIRO_QQX', position: new Vec3(0.4, 64, 0.6) },
            3: { id: 3, type: 'mob', displayName: 'Cow', position: new Vec3(3.5, 64, 0.5) }
        }
    };
    assert.deepStrictEqual(entitiesOnSpot(bot, { x: 0, y: 64, z: 0 }), ['玩家 HIRO_QQX']);
    assert.deepStrictEqual(entitiesOnSpot(bot, { x: 3, y: 64, z: 0 }), ['Cow']);
    assert.deepStrictEqual(entitiesOnSpot(bot, { x: 5, y: 64, z: 5 }), []);
});
