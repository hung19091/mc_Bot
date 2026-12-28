const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { planAndWalk, isOnBlock, isCenteredOn } = require('./movement');

const registry = require('prismarine-registry')('1.20.4');

/** 假 bot：getPathFromTo 依序吐出 statuses，goto 只記錄有沒有被呼叫。 */
function createBot(statuses) {
    const calls = { goto: 0 };
    const bot = {
        registry,
        version: '1.20.4',
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { items: () => [], slots: [] },
        world: {},
        pathfinder: {
            thinkTimeout: 5000,
            setMovements() {},
            setGoal() {},
            *getPathFromTo() {
                for (const status of statuses) {
                    yield { result: { status, path: [{ x: 3.5, y: 64, z: 0.5 }] } };
                }
            },
            goto: async () => { calls.goto += 1; }
        },
        stopDigging() {},
        clearControlStates() {}
    };
    return { bot, calls };
}

test('planAndWalk：算不出路線時不移動，回報最接近的點', async () => {
    const { bot, calls } = createBot(['partial', 'partial', 'noPath']);
    const result = await planAndWalk(bot, {}, () => true);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, '沒有可以走的路');
    assert.strictEqual(result.closest, '(3, 64, 0)');
    assert.strictEqual(calls.goto, 0);
    assert.strictEqual(bot.pathfinder.thinkTimeout, 5000);
});

test('planAndWalk：算出完整路線才開始走', async () => {
    const { bot, calls } = createBot(['partial', 'success']);
    assert.deepStrictEqual(await planAndWalk(bot, {}, () => true), { ok: true, planned: true });
    assert.strictEqual(calls.goto, 1);
});

test('isCenteredOn 比 isOnBlock 嚴格：偏到格子邊緣就要站回中央', () => {
    const at = (x, z) => ({ entity: { position: new Vec3(x, 47, z) } });
    // 踏板在 (-1984, 47, 4048)，中央是 (-1983.5, 4048.5)
    assert.strictEqual(isCenteredOn(at(-1983.6, 4048.4), -1984, 47, 4048), true);
    const edge = at(-1984.15, 4048.5); // 腳已經跨到 -1985 那格
    assert.strictEqual(isOnBlock(edge, -1984, 47, 4048), true);
    assert.strictEqual(isCenteredOn(edge, -1984, 47, 4048), false);
});

test('watchProgress：照路線走卻站著不動太久，就停下 pathfinder 並丟錯', async () => {
    const { watchProgress } = require('./movement');
    const { TASK_CONFIG } = require('./shared');
    const { Vec3 } = require('vec3');
    const saved = TASK_CONFIG.pathStuckMs;
    TASK_CONFIG.pathStuckMs = 300;
    let stopped = false;
    const bot = { entity: { position: new Vec3(1, 2, 3) }, pathfinder: { stop: () => { stopped = true; } } };
    try {
        await assert.rejects(watchProgress(bot, new Promise(() => {})), /卡在/);
        assert.ok(stopped);
        // 有在走就不會被打斷
        const walking = new Promise((resolve) => setTimeout(resolve, 600));
        const mover = setInterval(() => { bot.entity.position = bot.entity.position.offset(1, 0, 0); }, 100);
        await watchProgress(bot, walking).finally(() => clearInterval(mover));
    } finally {
        TASK_CONFIG.pathStuckMs = saved;
    }
});

test('watchProgress：在水裡上下浮動不算有在走', async () => {
    const { watchProgress } = require('./movement');
    const { TASK_CONFIG } = require('./shared');
    const { Vec3 } = require('vec3');
    const saved = TASK_CONFIG.pathStuckMs;
    TASK_CONFIG.pathStuckMs = 300;
    const bot = { entity: { position: new Vec3(0, 100, 0) }, pathfinder: { stop: () => {} } };
    let up = false;
    const bob = setInterval(() => { up = !up; bot.entity.position = new Vec3(0, up ? 100.6 : 100, 0); }, 50);
    try {
        await assert.rejects(watchProgress(bot, new Promise(() => {})), /卡在/);
    } finally {
        clearInterval(bob);
        TASK_CONFIG.pathStuckMs = saved;
    }
});

test('checkStandable：腳那格是下半磚（站上去腳還在這格，here 給的就是它）站得上去；上半磚、整塊照樣說要填上面一格', () => {
    const { checkStandable } = require('./movement');
    const Block = require('prismarine-block')(registry);
    const make = (name, props) => (props ? Block.fromProperties(name, props, 0) : Block.fromStateId(registry.blocksByName[name].defaultState, 0));
    const botWith = (feet, { head = 'air', above = 'air' } = {}) => ({
        blockAt: (pos) => (pos.y === 3 ? feet : pos.y === 4 ? make(head) : pos.y === 5 ? make(above) : make('stone'))
    });
    const bottom = make('smooth_quartz_slab', { type: 'bottom', waterlogged: false });
    const top = make('smooth_quartz_slab', { type: 'top', waterlogged: false });
    assert.doesNotThrow(() => checkStandable(botWith(bottom), 0, 3, 0));
    assert.doesNotThrow(() => checkStandable(botWith(make('white_carpet')), 0, 3, 0));
    assert.throws(() => checkStandable(botWith(bottom, { above: 'stone' }), 0, 3, 0), /頭會撞到 stone/);
    assert.throws(() => checkStandable(botWith(top), 0, 3, 0), /是實心方塊（smooth_quartz_slab）.*y = 4/);
    assert.throws(() => checkStandable(botWith(make('stone')), 0, 3, 0), /是實心方塊（stone）/);
});

test('goToBlock near：走到離目標 near 格內就好，不站正中央；已經夠近就不走；卡住但只差一點也算到了', async () => {
    const { goToBlock } = require('./movement');
    const { bot } = createBot(['success']);
    let goal = null;
    bot.pathfinder.goto = async (g) => { goal = g; bot.entity.position = new Vec3(5.2, 64, 0.7); };
    await goToBlock(bot, [7, 64, 0], () => true, { near: 3 });
    assert.ok(goal, '有走');
    assert.strictEqual(goal.rangeSq, 9);
    assert.deepStrictEqual(bot.entity.position, new Vec3(5.2, 64, 0.7));   // 沒有再挪到正中央
    goal = null;
    await goToBlock(bot, [7, 64, 0], () => true, { near: 3 });
    assert.strictEqual(goal, null);  // 已經在 3 格內
    const { bot: stuck } = createBot(['noPath']);
    stuck.entity.position = new Vec3(10.5, 64, 0.5);
    await assert.rejects(goToBlock(stuck, [30, 64, 0], () => true, { near: 2 }), /靠近失敗/);
});
