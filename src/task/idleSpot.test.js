// 閒置任務：沒事做去待機點（切分流、傳送），已經在就不再傳送，失敗一段時間內不再試；要做事先回基地。
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const config = require('../../config');
const home = require('./home');
const shard = require('../core/shard');
const idleSpot = require('./idleSpot');

function fakeBot() {
    return { username: 'HIRO_NAGA', entity: { position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' } };
}

async function withStubs(fn) {
    const saved = { warpHome: home.warpHome, ensureShard: shard.ensureShard, spot: config.IDLE_SPOT, bots: config.BOTS, home: config.TASK_HOME_COMMAND, log: console.log };
    const calls = [];
    const logs = [];
    config.IDLE_SPOT = { enabled: true, retryMs: 60000 };
    config.BOTS = [{ id: 'main', username: 'HIRO_NAGA', idleSpot: { shard: 37, command: '/homes tower' } }, { id: 'bot2', username: 'HIRO_QQX' }];
    config.TASK_HOME_COMMAND = '/warp base';
    console.log = (t) => logs.push(String(t));
    Object.assign(idleSpot._state, { spot: null, failedAt: 0, going: false });
    try {
        await fn({ calls, logs });
    } finally {
        Object.assign(home, { warpHome: saved.warpHome });
        shard.ensureShard = saved.ensureShard;
        config.IDLE_SPOT = saved.spot;
        config.BOTS = saved.bots;
        config.TASK_HOME_COMMAND = saved.home;
        console.log = saved.log;
        Object.assign(idleSpot._state, { spot: null, failedAt: 0, going: false });
    }
}

test('閒置：切到 37 分流、傳送 /homes tower；已經在待機點就不再傳送；要做事先回基地', async () => {
    await withStubs(async ({ calls }) => {
        const bot = fakeBot();
        shard.ensureShard = async (b, want) => { calls.push(`/ts ${want}`); return { ok: true }; };
        home.warpHome = async (b, isActive, { command }) => {
            calls.push(command);
            b.entity.position = command === '/homes tower' ? new Vec3(1000, 100, 1000) : new Vec3(0, 64, 0);
            return true;
        };
        assert.strictEqual(await idleSpot.goIdle(bot, () => true, '任務冷卻中'), true);
        assert.deepStrictEqual(calls, ['/ts 37', '/homes tower']);
        assert.strictEqual(idleSpot.isAtIdleSpot(bot), true);
        // 還在待機點：不再傳送
        assert.strictEqual(await idleSpot.goIdle(bot, () => true, '任務冷卻中'), true);
        assert.strictEqual(calls.length, 2);
        // 有任務：回基地
        assert.strictEqual(await idleSpot.leaveIdle(bot, () => true), true);
        assert.deepStrictEqual(calls.slice(2), ['/warp base']);
        // 不在待機點（已經回基地）再 leave 不傳送
        assert.strictEqual(await idleSpot.leaveIdle(bot, () => true), false);
        assert.strictEqual(calls.length, 3);
    });
});

test('閒置：在待機點死掉或被傳走（離開太遠）就不算在，下次閒著再去', async () => {
    await withStubs(async ({ calls }) => {
        const bot = fakeBot();
        shard.ensureShard = async () => ({ ok: true });
        home.warpHome = async (b, isActive, { command }) => { calls.push(command); b.entity.position = new Vec3(1000, 100, 1000); return true; };
        await idleSpot.goIdle(bot, () => true);
        bot.entity.position = new Vec3(0, 64, 0); // 重生在別處
        assert.strictEqual(idleSpot.isAtIdleSpot(bot), false);
        await idleSpot.goIdle(bot, () => true);
        assert.deepStrictEqual(calls, ['/homes tower', '/homes tower']);
    });
});

test('閒置：傳送不到（沒設 home）retryMs 內不再試、原地待機；關掉就不去', async () => {
    await withStubs(async ({ calls, logs }) => {
        const bot = fakeBot();
        shard.ensureShard = async () => ({ ok: true });
        home.warpHome = async (b, isActive, { command }) => { calls.push(command); return false; };
        assert.strictEqual(await idleSpot.goIdle(bot, () => true), false);
        assert.strictEqual(await idleSpot.goIdle(bot, () => true), false);
        assert.deepStrictEqual(calls, ['/homes tower']); // 第二次沒送
        assert.ok(logs.some((l) => l.includes('去不了待機點') && l.includes('1 分鐘內不再試')));
        config.IDLE_SPOT = { enabled: false };
        idleSpot._state.failedAt = 0;
        assert.strictEqual(await idleSpot.goIdle(bot, () => true), false);
        assert.strictEqual(calls.length, 1);
    });
});

test('閒置：切不到分流就不傳送', async () => {
    await withStubs(async ({ calls }) => {
        const bot = fakeBot();
        shard.ensureShard = async () => ({ ok: false, reason: '送了 /ts 37 還是沒切到' });
        home.warpHome = async (b, isActive, { command }) => { calls.push(command); return true; };
        assert.strictEqual(await idleSpot.goIdle(bot, () => true), false);
        assert.deepStrictEqual(calls, []);
    });
});

test('閒置：待機點照帳號分開，沒寫 idleSpot 的帳號不去（照舊在基地待命），也不會試別的帳號的 home', async () => {
    await withStubs(async ({ calls }) => {
        shard.ensureShard = async (b, want) => { calls.push(`/ts ${want}`); return { ok: true }; };
        home.warpHome = async (b, isActive, { command }) => { calls.push(command); b.entity.position = new Vec3(500, 80, 500); return true; };
        const bot2 = { ...fakeBot(), username: 'HIRO_QQX' };
        assert.strictEqual(idleSpot.isEnabled(bot2), false);
        assert.strictEqual(await idleSpot.goIdle(bot2, () => true), false);
        assert.deepStrictEqual(calls, []);
        // bot2 寫了自己的待機點（不用切分流）
        config.BOTS[1].idleSpot = { command: '/homes afk' };
        assert.strictEqual(await idleSpot.goIdle(bot2, () => true), true);
        assert.deepStrictEqual(calls, ['/homes afk']);
    });
});
