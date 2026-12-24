const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { installDamageRetreat, retreatSettings, findFood } = require('./damageRetreat');

const FAST = { teleportWaitMs: 1, loginGraceMs: 0, qskipWaitMs: 1, pollMs: 5 };
const SETTINGS = { enabled: true, warp: '/warp HIRO_QQX_2', qskip: true, healWaitMaxMs: 2000 };

function createBot({ items = [{ name: 'cooked_beef', count: 10 }], health = 20, food = 14 } = {}) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        health,
        food,
        entity: {},
        chats: [],
        registry: { foodsByName: { cooked_beef: { foodPoints: 8 }, bread: { foodPoints: 5 }, rotten_flesh: { foodPoints: 4 } } },
        inventory: { items: () => items },
        chat(text) { this.chats.push(text); },
        clearControlStates() { },
        async equip(item) { this.held = item; },
        async consume() {
            this.held.count -= 1;
            if (this.held.count === 0) items.splice(items.indexOf(this.held), 1);
            this.food = Math.min(20, this.food + 8);
            this.emit('health');
        }
    });
    return bot;
}

function damage(bot, health) {
    bot.health = health;
    bot.emit('health');
}

/** 血慢慢回：飽食度滿了每 10ms 回 5 點。 */
function regenerate(bot) {
    const timer = setInterval(() => {
        if (bot.food >= 18 && bot.health < 20) {
            bot.health = Math.min(20, bot.health + 5);
            bot.emit('health');
        }
    }, 10);
    return () => clearInterval(timer);
}

async function until(check, ms = 2000) {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) throw new Error('等太久');
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

test('任務中掉血：停下任務 → 回基地 → /qskip → 吃飽、回滿血 → 恢復任務', async () => {
    const bot = createBot();
    const calls = [];
    const guard = installDamageRetreat(bot, {
        pauseActivity: () => { calls.push('pause'); return { mode: 'task', resume: () => calls.push('resume') }; }
    }, { settings: SETTINGS, timing: FAST });
    const stopRegen = regenerate(bot);

    damage(bot, 17);
    assert.strictEqual(guard.isRetreating(), true);
    assert.strictEqual(guard.pausedMode(), 'task');
    damage(bot, 15); // 撤退途中再掉血不會重來一次
    await until(() => calls.includes('resume'));
    stopRegen();

    assert.deepStrictEqual(calls, ['pause', 'resume']);
    assert.deepStrictEqual(bot.chats, ['/warp HIRO_QQX_2', '/qskip']);
    assert.strictEqual(bot.food, 20);
    assert.strictEqual(bot.health, 20);
    assert.strictEqual(guard.isRetreating(), false);
    assert.strictEqual(guard.pausedMode(), null);
    guard.remove();
});

test('挖土中掉血不送 /qskip；沒開就完全不管', async () => {
    const bot = createBot({ food: 20 });
    let resumed = false;
    const guard = installDamageRetreat(bot, { pauseActivity: () => ({ mode: 'mining', resume: () => { resumed = true; } }) },
        { settings: SETTINGS, timing: FAST });
    const stopRegen = regenerate(bot);
    damage(bot, 19);
    await until(() => resumed);
    stopRegen();
    assert.deepStrictEqual(bot.chats, ['/warp HIRO_QQX_2']);
    guard.remove();

    const off = createBot();
    let paused = false;
    const offGuard = installDamageRetreat(off, { pauseActivity: () => { paused = true; return { mode: 'task' }; } },
        { settings: { ...SETTINGS, enabled: false }, timing: FAST });
    damage(off, 10);
    assert.strictEqual(paused, false);
    assert.deepStrictEqual(off.chats, []);
    offGuard.remove();
});

test('剛登入／重生的血量跳動不算受傷；回血不算', () => {
    const bot = createBot();
    let paused = 0;
    const guard = installDamageRetreat(bot, { pauseActivity: () => { paused += 1; return { mode: 'idle' }; } },
        { settings: SETTINGS, timing: { ...FAST, loginGraceMs: 60000 } });
    damage(bot, 12);
    bot.emit('spawn');
    damage(bot, 20);
    assert.strictEqual(paused, 0);
    guard.remove();
});

test('回不滿血等到上限就照樣出發', async () => {
    const bot = createBot({ items: [], food: 20 });
    let resumed = false;
    const guard = installDamageRetreat(bot, { pauseActivity: () => ({ mode: 'idle', resume: () => { resumed = true; } }) },
        { settings: { ...SETTINGS, healWaitMaxMs: 30 }, timing: FAST });
    damage(bot, 10);
    await until(() => !guard.isRetreating());
    assert.strictEqual(resumed, true);
    assert.strictEqual(bot.health, 10);
    guard.remove();
});

test('找吃的：牛排優先，不吃腐肉', () => {
    assert.strictEqual(findFood(createBot({ items: [{ name: 'bread', count: 3 }, { name: 'cooked_beef', count: 1 }] })).name, 'cooked_beef');
    assert.strictEqual(findFood(createBot({ items: [{ name: 'rotten_flesh', count: 3 }, { name: 'bread', count: 1 }] })).name, 'bread');
    assert.strictEqual(findFood(createBot({ items: [{ name: 'rotten_flesh', count: 3 }, { name: 'dirt', count: 1 }] })), null);
});

test('控制台的 MC_BOT_RETREAT_ON_DAMAGE 蓋過 config.js', () => {
    assert.strictEqual(retreatSettings({ MC_BOT_RETREAT_ON_DAMAGE: '1' }).enabled, true);
    assert.strictEqual(retreatSettings({ MC_BOT_RETREAT_ON_DAMAGE: '0' }).enabled, false);
    assert.strictEqual(typeof retreatSettings({}).warp, 'string');
});

test('先 /rtp 離開危險的地方，被傳走才 /warp 回基地，後面照舊', async () => {
    const bot = createBot();
    bot.entity = { position: { x: 0, y: -70, z: 0 } };
    const calls = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        if (text === '/rtp') setTimeout(() => { bot.entity.position = { x: 1234, y: 70, z: 567 }; bot.emit('forcedMove'); }, 20);
    };
    const guard = installDamageRetreat(bot, {
        pauseActivity: () => { calls.push('pause'); return { mode: 'build', resume: () => calls.push('resume') }; }
    }, { settings: { ...SETTINGS, escape: '/rtp' }, timing: { ...FAST, escapeWaitMs: 2000, escapeSettleMs: 1 } });
    const stopRegen = regenerate(bot);
    const orig = console.log;
    const logs = [];
    console.log = (text) => logs.push(String(text));
    try {
        damage(bot, 12);
        await until(() => calls.includes('resume'));
    } finally {
        console.log = orig;
        stopRegen();
        guard.remove();
    }
    assert.deepStrictEqual(bot.chats, ['/rtp', '/warp HIRO_QQX_2']);
    assert.deepStrictEqual(calls, ['pause', 'resume']);
    assert.ok(logs.some((l) => l.includes('/rtp 傳送到 (1234.0, 70.0, 567.0)')));
});

test('/rtp 沒被傳走（冷卻中）等滿時間照樣回基地；escape 設空字串就不送', async () => {
    const orig = console.log;
    console.log = () => { };
    try {
        const bot = createBot({ food: 20 });
        const calls = [];
        const guard = installDamageRetreat(bot, {
            pauseActivity: () => ({ mode: 'mining', resume: () => calls.push('resume') })
        }, { settings: { ...SETTINGS, escape: '/rtp' }, timing: { ...FAST, escapeWaitMs: 50 } });
        const stopRegen = regenerate(bot);
        damage(bot, 15);
        await until(() => calls.includes('resume'));
        stopRegen();
        guard.remove();
        assert.deepStrictEqual(bot.chats, ['/rtp', '/warp HIRO_QQX_2']);

        const bot2 = createBot({ food: 20 });
        const guard2 = installDamageRetreat(bot2, {
            pauseActivity: () => ({ mode: 'mining', resume: () => calls.push('resume2') })
        }, { settings: { ...SETTINGS, escape: '' }, timing: FAST });
        const stopRegen2 = regenerate(bot2);
        damage(bot2, 15);
        await until(() => calls.includes('resume2'));
        stopRegen2();
        guard2.remove();
        assert.deepStrictEqual(bot2.chats, ['/warp HIRO_QQX_2']);
    } finally {
        console.log = orig;
    }
});
