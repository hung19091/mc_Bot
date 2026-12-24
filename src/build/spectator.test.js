// 建築飛行的「不滑過頭」和 /cgm 觀察者模式穿牆的測試（假 bot，不連伺服器）。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { stepToward } = require('./flyStep');
const spectator = require('./spectator');
const hover = require('./hover');

const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
const SOLID = { name: 'stone', boundingBox: 'block' };

/** 一路飛到 point，回傳經過的每個位置。 */
function flyAll(from, point, maxTicks = 500) {
    const path = [];
    let pos = from;
    let velocity = new Vec3(0, 0, 0);
    for (let i = 0; i < maxTicks; i++) {
        const step = stepToward(pos, velocity, point);
        pos = step.next;
        velocity = step.velocity;
        path.push(pos);
        if (step.arrived) return path;
    }
    throw new Error('飛不到');
}

test('飛行一步：移動不到 1 格也不會滑過頭（以前會滑約 1 格撞到旁邊的音階盒）', () => {
    const from = new Vec3(-4587.7, 17, -2011.5);
    const target = new Vec3(-4587.5, 17, -2011.5);
    const path = flyAll(from, target);
    for (const p of path) {
        assert.ok(p.x >= -4587.7 - 1e-9 && p.x <= -4587.5 + 1e-9, `跑出範圍：${p}`);
        assert.strictEqual(p.z, -2011.5);
    }
    assert.ok(path[path.length - 1].equals(target));
});

test('飛行一步：照原版速度加速（衝刺最快每 tick 約 1.09 格），方向一直對著航點', () => {
    const from = new Vec3(0, 10, 0);
    const target = new Vec3(30, 10, 40);
    const path = flyAll(from, target);
    let prev = from;
    for (const p of path) {
        assert.ok(p.distanceTo(prev) <= 1.1, `一步太大：${p.distanceTo(prev)}`);
        // 都在起點到終點的直線上
        const t = (p.x - from.x) / 30;
        assert.ok(Math.abs(p.z - (from.z + 40 * t)) < 1e-6);
        prev = p;
    }
    assert.strictEqual(path.length > 40, true); // 50 格不會一瞬間到
    assert.ok(path[path.length - 1].equals(target));
});

test('飛行一步：上一段留下的側向速度不會帶進下一段', () => {
    const step = stepToward(new Vec3(0, 0, 0), new Vec3(1, 0, 0), new Vec3(0, 0, 5));
    assert.strictEqual(step.next.x, 0);
    assert.ok(step.next.z > 0);
});

/** 假 bot：world 是實心方塊的座標；/cgm 會在 delayMs 後切換遊戲模式（willSwitch 為 false 就不切）。 */
function ghostBot({ solid = [], start = new Vec3(0.5, 1, 0.5), willSwitch = true, delayMs = 5, teleportBackTo = null } = {}) {
    const bot = new EventEmitter();
    const world = new Set(solid);
    bot.world = world;
    bot.game = { gameMode: 'survival' };
    bot.physics = { gravity: 0.08 };
    bot.entity = { position: start.clone(), velocity: new Vec3(0, 0, 0), onGround: true };
    bot.chats = [];
    bot.blockAt = (pos) => (world.has(key(pos)) ? { ...SOLID, position: pos.floored() } : { name: 'air', boundingBox: 'empty', position: pos.floored() });
    bot.chat = (text) => {
        bot.chats.push(text);
        if (text !== '/cgm' || !willSwitch) return;
        setTimeout(() => {
            bot.game.gameMode = bot.game.gameMode === 'spectator' ? 'survival' : 'spectator';
            if (bot.game.gameMode === 'survival' && teleportBackTo) bot.entity.position = teleportBackTo.clone();
        }, delayMs);
    };
    const timer = setInterval(() => bot.emit('physicsTick'), 1);
    bot.close = () => clearInterval(timer);
    return bot;
}

function withConfig(values, fn) {
    return async () => {
        const saved = { ...spectator.SPECTATOR_CONFIG };
        Object.assign(spectator.SPECTATOR_CONFIG, { switchTimeoutMs: 200, settleMs: 5 }, values);
        try {
            await fn();
        } finally {
            Object.assign(spectator.SPECTATOR_CONFIG, saved);
        }
    };
}

test('/cgm：切過去、穿牆直線飛、切回來；觀察者模式期間關掉重力，切回來才還原', withConfig({}, async () => {
    // 中間一道牆 x=2..3
    const wall = [];
    for (let y = 0; y <= 5; y++) for (let z = -2; z <= 2; z++) { wall.push(`2,${y},${z}`); wall.push(`3,${y},${z}`); }
    const bot = ghostBot({ solid: wall });
    try {
        assert.strictEqual(await spectator.enter(bot, () => true), true);
        assert.strictEqual(bot.physics.gravity, 0);
        const moved = await spectator.moveThrough(bot, new Vec3(6.5, 1, 0.5), () => true);
        assert.deepStrictEqual(moved, { ok: true });
        assert.ok(bot.entity.position.equals(new Vec3(6.5, 1, 0.5)));
        const left = await spectator.leave(bot, () => true);
        assert.deepStrictEqual(left, { ok: true, movedBack: false });
        assert.strictEqual(bot.game.gameMode, 'survival');
        assert.strictEqual(bot.physics.gravity, 0.08);
        assert.deepStrictEqual(bot.chats, ['/cgm', '/cgm']);
    } finally {
        bot.close();
    }
}));

test('/cgm：要切回來的位置塞不下身體，先往上找空位再切', withConfig({}, async () => {
    const bot = ghostBot({ solid: ['0,1,0', '0,2,0'] });
    try {
        bot.game.gameMode = 'spectator'; // 例如斷線重連後還在觀察者模式
        const left = await spectator.leave(bot, () => true);
        assert.strictEqual(left.ok, true);
        assert.ok(bot.entity.position.equals(new Vec3(0.5, 3, 0.5)), `${bot.entity.position}`);
        assert.strictEqual(bot.game.gameMode, 'survival');
    } finally {
        bot.close();
    }
}));

test('/cgm：切不過去（例如飛行時間用完）就冷卻，一段時間內不再送', withConfig({}, async () => {
    const bot = ghostBot({ willSwitch: false });
    try {
        assert.strictEqual(spectator.available(bot), true);
        assert.strictEqual(await spectator.enter(bot, () => true), false);
        assert.strictEqual(spectator.available(bot), false);
        assert.strictEqual(await spectator.enter(bot, () => true), false);
        assert.deepStrictEqual(bot.chats, ['/cgm']); // 冷卻中不再送
    } finally {
        bot.close();
    }
}));

test('/cgm：切回來被伺服器傳回別處要回報', withConfig({}, async () => {
    const bot = ghostBot({ teleportBackTo: new Vec3(50.5, 1, 50.5) });
    try {
        await spectator.enter(bot, () => true);
        const left = await spectator.leave(bot, () => true);
        assert.deepStrictEqual(left, { ok: true, movedBack: true });
    } finally {
        bot.close();
    }
}));

test('搆不到又不能飛：用 /cgm 穿牆到站得住的位置，切回來就搆得到', withConfig({}, async () => {
    // 地板 y=0；目標 (10, 1, 0)；BOT 被關在 (0,1,0) 的小房間（四面和頭頂都是牆）
    const solid = [];
    for (let x = -3; x <= 14; x++) for (let z = -4; z <= 4; z++) solid.push(`${x},0,${z}`);
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { solid.push(`${x},1,${z}`); solid.push(`${x},2,${z}`); }
    solid.push('0,3,0');
    const bot = ghostBot({ solid });
    try {
        const cell = new Vec3(10, 1, 0);
        const reach = await hover.getWithinReach(bot, cell, () => true, {}); // 假 bot 沒有飛行權限 → 不會先試一般飛行
        assert.strictEqual(reach.ok, true, reach.reason);
        assert.strictEqual(reach.spectated, true);
        assert.strictEqual(reach.flying, false); // 挑站得住的位置，不用再懸停
        assert.strictEqual(bot.game.gameMode, 'survival');
        assert.ok(hover.canReachFrom(bot.entity.position, cell));
        assert.ok(hover.hasFloor(bot, bot.entity.position));
        assert.deepStrictEqual(bot.chats, ['/cgm', '/cgm']);
    } finally {
        bot.close();
    }
}));

test('leaveBeforeSwitch：不在觀察者模式什麼都不送；在的話切回來', async () => {
    const { leaveBeforeSwitch } = require('./spectator');
    const sent = [];
    const normal = { entity: {}, game: { gameMode: 'survival' }, chat: (t) => sent.push(t) };
    assert.deepStrictEqual(await leaveBeforeSwitch(normal, '測試'), { ok: true });
    assert.deepStrictEqual(sent, []);
});
