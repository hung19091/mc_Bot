const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');

const aura = require('./killAura');

const SETTINGS = { enabled: true, reach: 3.5, safeReach: 2.9, maxTargets: 3, cooldownMs: 10 };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createBot(mobs) {
    const bot = new EventEmitter();
    bot.entity = { id: 0, position: new Vec3(0, 64, 0), eyeHeight: 1.62 };
    bot.entities = { 0: bot.entity };
    mobs.forEach(([name, x, type = 'hostile'], i) => {
        bot.entities[i + 1] = { id: i + 1, name, type, position: new Vec3(x, 64, 0), width: 0.6, height: 1.8 };
    });
    bot.attacked = [];
    bot.attack = (entity) => bot.attacked.push(entity.name);
    bot.lookAt = async () => {};
    return bot;
}

test('targetsInReach：照眼睛到碰撞箱的距離挑打得到的，近的先，最多幾隻', () => {
    const bot = createBot([['zombie', 3.6], ['slime', 1.5], ['skeleton', 2.5], ['husk', 6]]);
    const names = aura.targetsInReach(bot, () => true, 3.5, 3).map((e) => e.name);
    assert.deepStrictEqual(names, ['slime', 'skeleton', 'zombie']); // zombie 碰撞箱邊緣 3.3 格內，husk 太遠
    assert.deepStrictEqual(aura.targetsInReach(bot, () => true, 3.5, 1).map((e) => e.name), ['slime']);
});

test('手長：超過安全距離的攻擊連續 6 次沒打中就退回 2.9 格；打中一次就重算', async () => {
    aura.resetAuraState();
    const bot = createBot([['zombie', 3.6]]);
    const zombie = bot.entities[1];
    const logs = [];
    const strike = (hit) => aura.strike(bot, [zombie], { settings: SETTINGS, verifyMs: 5, log: (t) => logs.push(t) })
        .then(() => { if (hit) bot.emit('entityHurt', zombie, bot.entity); });
    for (let i = 0; i < 5; i++) await strike(false);
    await strike(true); // 第 6 次打中：重算
    await wait(20);
    assert.strictEqual(aura.currentReach(SETTINGS), 3.5);
    for (let i = 0; i < 6; i++) await strike(false);
    await wait(20);
    assert.strictEqual(aura.currentReach(SETTINGS), 2.9);
    assert.strictEqual(logs.filter((t) => t.includes('退回 2.9 格')).length, 1);
    // 近的（安全距離內）沒打中不算
    aura.resetAuraState();
    const near = createBot([['zombie', 1.5]]);
    for (let i = 0; i < 8; i++) await aura.strike(near, [near.entities[1]], { settings: SETTINGS, verifyMs: 5, log: () => {} });
    await wait(20);
    assert.strictEqual(aura.currentReach(SETTINGS), 3.5);
});

test('多隻：第 2 隻以後連續 6 次沒打中就退回一次打 1 隻；怪物不見了（打死、卸載）不算沒打中；別人打的不算', async () => {
    aura.resetAuraState();
    const bot = createBot([['zombie', 1.5], ['skeleton', 2], ['husk', 2.2]]);
    const [a, b, c] = [bot.entities[1], bot.entities[2], bot.entities[3]];
    const logs = [];
    // 別人打到 b 不算
    for (let i = 0; i < 6; i++) {
        await aura.strike(bot, [a, b], { settings: SETTINGS, verifyMs: 5, log: (t) => logs.push(t) });
        bot.emit('entityHurt', b, { id: 99 });
    }
    await wait(20);
    assert.strictEqual(aura.currentMaxTargets(SETTINGS), 1);
    assert.ok(logs.some((t) => t.includes('退回一次打 1 隻')));

    aura.resetAuraState();
    for (let i = 0; i < 6; i++) await aura.strike(bot, [a, c], { settings: SETTINGS, verifyMs: 5, log: () => {} });
    delete bot.entities[3]; // husk 被打死了
    await wait(20);
    assert.strictEqual(aura.currentMaxTargets(SETTINGS), 3);
    assert.deepStrictEqual(bot.attacked.slice(0, 2), ['zombie', 'skeleton']);
});

test('常駐光環：打身邊的敵對生物（史萊姆、殭屍），不打殭屍化豬布林、玩家；定點擊殺在跑、開著箱子時不打', async () => {
    aura.resetAuraState();
    const bot = createBot([['slime', 1.5, 'mob'], ['zombie', 2], ['zombified_piglin', 1.2], ['HIRO', 1, 'player']]);
    let allowed = false;
    const guard = aura.installKillAura(bot, { canAttack: () => allowed }, { settings: SETTINGS });
    try {
        await wait(30);
        assert.deepStrictEqual(bot.attacked, []); // canAttack false
        allowed = true;
        bot.currentWindow = {};
        await wait(30);
        assert.deepStrictEqual(bot.attacked, []); // 開著箱子
        bot.currentWindow = null;
        await wait(30);
        assert.ok(bot.attacked.includes('slime'));
        assert.ok(bot.attacked.includes('zombie'));
        assert.ok(!bot.attacked.includes('zombified_piglin'));
        assert.ok(!bot.attacked.includes('HIRO'));
    } finally {
        guard.remove();
    }
});
