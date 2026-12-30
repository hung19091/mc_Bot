const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const stand = require('./stand');
const { GIVE_UP_EVENT } = require('./craftCycle');

Object.assign(stand.STAND_CONFIG, { checkEveryMs: 1, walkBackWaitMs: 1 });

function fakeBot(position) {
    const bot = new EventEmitter();
    bot.entity = { position };
    bot.clearControlStates = () => {};
    bot.pathfinder = { setGoal() {} };
    bot.look = async () => {};
    return bot;
}

test('定點站立：被伺服器拉回 24 格外，重新走過去 3 次都站不住 → 發出「做不下去」（不用等 20 分鐘卡住）', async () => {
    const bot = fakeBot(new Vec3(7733.5, 95, -2539.5));
    const walks = [];
    const saved = stand.deps.goToBlock;
    stand.deps.goToBlock = async (b, pos) => {
        walks.push(pos);
        b.entity.position = new Vec3(pos[0] + 0.5, pos[1], pos[2] + 0.5); // 走到了
        b.entity.position = new Vec3(7733.5, 95, -2539.5);              // 又被拉回
        b.emit('forcedMove');
    };
    try {
        const gaveUp = new Promise((resolve) => bot.once(GIVE_UP_EVENT, resolve));
        stand.startStandLoop(bot, { standAt: [7758, 95, -2540] });
        const { reason } = await gaveUp;
        assert.strictEqual(walks.length, 3);
        assert.match(reason, /站不到定點 \(7758, 95, -2540\).*被伺服器拉回 3 次/);
    } finally {
        stand.stopStandLoop();
        stand.deps.goToBlock = saved;
    }
});

test('定點站立：走回去就站住了，不放棄', async () => {
    const bot = fakeBot(new Vec3(7733.5, 95, -2539.5));
    let gaveUp = false;
    bot.on(GIVE_UP_EVENT, () => { gaveUp = true; });
    const saved = stand.deps.goToBlock;
    stand.deps.goToBlock = async (b, pos) => { b.entity.position = new Vec3(pos[0] + 0.5, pos[1], pos[2] + 0.5); };
    try {
        stand.startStandLoop(bot, { standAt: [7758, 95, -2540] });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.strictEqual(gaveUp, false);
        assert.ok(bot.entity.position.x > 7758);
    } finally {
        stand.stopStandLoop();
        stand.deps.goToBlock = saved;
    }
});
