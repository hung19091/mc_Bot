const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { planAndWalk } = require('./movement');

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
    assert.deepStrictEqual(await planAndWalk(bot, {}, () => true), { ok: true });
    assert.strictEqual(calls.goto, 1);
});
