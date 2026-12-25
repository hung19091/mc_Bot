// 紅石粉、中繼器：現場比對、放（中繼器轉向）、調延遲（假 bot，不連伺服器）。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const redstone = require('./redstoneBlock');
const { planJob } = require('./jobs');
const { resolveBlockName, itemForBlock, displayName, isBuildable } = require('./blockNames');

const key = (p) => `${p.x},${p.y},${p.z}`;
const STONE = { name: 'stone', boundingBox: 'block' };
const repeaterState = (facing, delay) => ({
    name: 'repeater',
    boundingBox: 'block',
    facing,
    delay,
    getProperties() { return { facing: this.facing, delay: this.delay, locked: false, powered: false }; }
});
const WIRE = { name: 'redstone_wire', boundingBox: 'empty', getProperties: () => ({ north: 'side', power: 3 }) };

function fakeBot(world = {}, items = []) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        world,
        items,
        heldItem: null,
        entity: { position: new Vec3(0, 0, 0), yaw: 0 },
        inventory: { items: () => bot.items },
        blockAt(pos) {
            const block = world[key(pos)] || { name: 'air', boundingBox: 'empty' };
            return { ...block, position: pos };
        },
        equip: async (item) => { bot.heldItem = item; },
        look: async (yaw) => { bot.entity.yaw = yaw; }
    });
    const timer = setInterval(() => bot.emit('physicsTick'), 1);
    bot.close = () => clearInterval(timer);
    return bot;
}

function fakeBlueprint(cells) {
    const blocks = new Map(cells.map((c) => [key(c.pos), c]));
    return { blocks, max: new Vec3(0, 10, 0), counts: {} };
}

test('名稱：紅石粉、中繼器認得中文；紅石粉放的時候用 redstone 物品', () => {
    assert.strictEqual(resolveBlockName('紅石粉'), 'redstone_wire');
    assert.strictEqual(resolveBlockName('紅石'), 'redstone_wire');
    assert.strictEqual(resolveBlockName('中繼器'), 'repeater');
    assert.strictEqual(itemForBlock('redstone_wire'), 'redstone');
    assert.strictEqual(itemForBlock('repeater'), 'repeater');
    assert.strictEqual(itemForBlock('stone'), 'stone');
    assert.strictEqual(displayName('redstone_wire'), '紅石粉');
    assert.ok(isBuildable('repeater'));
    assert.ok(isBuildable('comparator'));
    assert.ok(!isBuildable('oak_wall_sign'));
});

test('中繼器：延遲 1→4 循環的右鍵次數；BOT 要面向 facing 的反方向放', () => {
    assert.strictEqual(redstone.delayClicks('1', '1'), 0);
    assert.strictEqual(redstone.delayClicks('1', '3'), 2);
    assert.strictEqual(redstone.delayClicks('4', '1'), 1);
    assert.strictEqual(redstone.delayClicks('3', '2'), 3);
    assert.strictEqual(redstone.lookDirectionFor('south'), 'north');
    assert.strictEqual(redstone.lookDirectionFor('east'), 'west');
});

test('現場比對：紅石粉只看有沒有；中繼器看方向和延遲；底下沒蓋的等下一輪', () => {
    const cells = [
        { pos: new Vec3(0, 1, 0), name: 'redstone_wire', props: { north: 'none', power: '0' } }, // 已經有（連線不同也算對）
        { pos: new Vec3(1, 1, 0), name: 'redstone_wire', props: {} },                           // 可以放
        { pos: new Vec3(2, 5, 0), name: 'redstone_wire', props: {} },                           // 底下是空氣
        { pos: new Vec3(3, 1, 0), name: 'repeater', props: { facing: 'north', delay: '2' } },   // 對
        { pos: new Vec3(4, 1, 0), name: 'repeater', props: { facing: 'north', delay: '4' } },   // 延遲不對
        { pos: new Vec3(5, 1, 0), name: 'repeater', props: { facing: 'east', delay: '1' } },    // 方向不對
        { pos: new Vec3(6, 1, 0), name: 'repeater', props: { facing: 'west', delay: '1' } }     // 被石頭佔住
    ];
    const world = {};
    for (let x = 0; x <= 6; x++) world[`${x},0,0`] = STONE;
    world['0,1,0'] = WIRE;
    world['3,1,0'] = repeaterState('north', 2);
    world['4,1,0'] = repeaterState('north', 1);
    world['5,1,0'] = repeaterState('south', 1);
    world['6,1,0'] = STONE;
    const bot = fakeBot(world);
    try {
        const bp = fakeBlueprint(cells);
        const wire = redstone.surveyRedstone(bot, bp, 'redstone_wire');
        assert.deepStrictEqual([wire.ok.length, wire.placeable.length, wire.noBase.length], [1, 1, 1]);
        const rep = redstone.surveyRedstone(bot, bp, 'repeater');
        assert.deepStrictEqual([rep.ok.length, rep.retune.length, rep.wrongFacing.length, rep.blocked.length], [1, 1, 1, 1]);

        const job = planJob(bot, bp, { block: 'repeater' });
        assert.deepStrictEqual(job.pool.map((t) => t.action), ['tune']); // 只有延遲不對的那個要調
        assert.match(job.label(job.pool[0]), /中繼器 north 延遲4/);
        assert.strictEqual(planJob(bot, bp, { block: 'redstone_wire' }).placeLeft, 1);
    } finally {
        bot.close();
    }
});

test('放中繼器：先轉向（面向 facing 的反方向）再放，放的時候不讓 mineflayer 轉頭', async () => {
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,0,0': STONE }, [{ name: 'repeater', count: 5 }]);
    const calls = [];
    bot._genericPlace = async (ref, face, options) => {
        calls.push({ ref: key(ref.position), face: key(face), forceLook: options.forceLook, yaw: bot.entity.yaw });
        bot.world[key(pos)] = repeaterState('east', 1);
    };
    try {
        const result = await redstone.placeRedstone(bot, { pos, name: 'repeater', props: { facing: 'east', delay: '1' } });
        assert.deepStrictEqual(result, { ok: true, method: 'air' });
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].ref, '0,1,0');          // 隔空放：點那一格本身
        assert.strictEqual(calls[0].forceLook, 'ignore');
        assert.strictEqual(calls[0].yaw, Math.PI / 2); // 要 facing east → BOT 面向 west（yaw π/2）
        assert.strictEqual(bot.heldItem.name, 'repeater');
    } finally {
        bot.close();
    }
});

test('放紅石粉：用 redstone 物品；隔空放沒反應就點底下方塊的頂面；身上沒有就不放', async () => {
    const restore = Object.assign({}, redstone.REDSTONE_CONFIG);
    redstone.REDSTONE_CONFIG.placeWaitMs = 30;
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,0,0': STONE }, [{ name: 'redstone', count: 64 }]);
    const refs = [];
    bot._genericPlace = async (ref) => {
        refs.push(key(ref.position));
        if (refs.length === 2) bot.world[key(pos)] = WIRE; // 第二次（點底下）才成功
    };
    try {
        const result = await redstone.placeRedstone(bot, { pos, name: 'redstone_wire', props: {} });
        assert.deepStrictEqual(result, { ok: true, method: 'base' });
        assert.deepStrictEqual(refs, ['0,1,0', '0,0,0']);
        assert.strictEqual(bot.heldItem.name, 'redstone');

        const empty = fakeBot({ '0,0,0': STONE }, []);
        assert.match((await redstone.placeRedstone(empty, { pos, name: 'redstone_wire', props: {} })).reason, /身上沒有 redstone/);
        empty.close();
    } finally {
        Object.assign(redstone.REDSTONE_CONFIG, restore);
        bot.close();
    }
});

test('調中繼器延遲：照目前延遲算右鍵次數，4 再按回到 1；伺服器漏掉就重算再按', async () => {
    const restore = Object.assign({}, redstone.REDSTONE_CONFIG);
    Object.assign(redstone.REDSTONE_CONFIG, { clickGapMs: 0, verifyTimeoutMs: 30 });
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,1,0': repeaterState('north', 3) });
    let clicks = 0;
    bot.activateBlock = async () => {
        clicks += 1;
        if (clicks === 1) return; // 第一下伺服器沒收到
        const b = bot.world['0,1,0'];
        b.delay = b.delay % 4 + 1;
    };
    try {
        const result = await redstone.setRepeaterDelay(bot, pos, '1', () => true);
        assert.strictEqual(result.ok, true);
        assert.strictEqual(bot.world['0,1,0'].delay, 1);
        assert.strictEqual(result.clicks, 3); // 3→4→1 要 2 下，漏了 1 下再補 1 下
    } finally {
        Object.assign(redstone.REDSTONE_CONFIG, restore);
        bot.close();
    }
});
