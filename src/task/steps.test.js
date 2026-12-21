const test = require('node:test');
const assert = require('node:assert');

test('countForTask：照任務還差多少拿，扣掉身上的，補成整組', () => {
    const { countForTask } = require('./steps');
    const bot = (owned) => ({ inventory: { items: () => (owned ? [{ name: 'cobblestone', count: owned }] : []) } });
    const info = { progress: 0, total: 256 };
    assert.strictEqual(countForTask(bot(0), ['cobblestone'], info), 256);
    assert.strictEqual(countForTask(bot(30), ['cobblestone'], info), 256);          // 還差 226 → 補成 4 組
    assert.strictEqual(countForTask(bot(0), ['cobblestone'], { progress: 200, total: 256 }), 64);
    assert.strictEqual(countForTask(bot(300), ['cobblestone'], info), 0);          // 身上已經夠了
    assert.throws(() => countForTask(bot(0), ['cobblestone'], null), /讀不到側邊欄/);
});

test('試跑時 take 的 count: task 不讀側邊欄，直接拿 256 個', async () => {
    const { Vec3 } = require('vec3');
    const { runSteps } = require('./steps');
    const signChest = require('../mining/signChest');
    Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });
    Object.assign(signChest.SIGN_CHEST_CONFIG, { afterOpenWaitMs: 0 });
    const inventory = [];
    const withdrawn = [];
    const bot = {
        on() { }, removeListener() { },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        blockAt: (pos) => ({ name: pos.equals(new Vec3(3, 64, 0)) ? 'chest' : 'air', position: pos }),
        clearControlStates() { },
        async openChest() {
            return {
                containerItems: () => [{ name: 'bone_meal', type: 8, count: 640 }],
                async withdraw(type, metadata, count) {
                    withdrawn.push(count);
                    inventory.push({ name: 'bone_meal', type, count });
                },
                close() { }
            };
        }
    };
    const steps = [{ take: ['bone_meal'], chest: [3, 64, 0], count: 'task' }];
    await runSteps(bot, steps, () => true, [], { test: true });
    assert.deepStrictEqual(withdrawn, [256]);
    await assert.rejects(runSteps(bot, steps, () => true), /讀不到側邊欄/); // 正式跑還是要讀側邊欄
});

test('countForTask per：繁殖每隻算 4 個小麥，24 隻要 96 → 拿 128；身上夠了不拿', () => {
    const { countForTask } = require('./steps');
    const bot = (owned) => ({ inventory: { items: () => (owned ? [{ name: 'wheat', count: owned }] : []) } });
    assert.strictEqual(countForTask(bot(0), ['wheat'], { progress: 0, total: 24 }, 4), 128);
    assert.strictEqual(countForTask(bot(0), ['wheat'], { progress: 20, total: 24 }, 4), 64);
    assert.strictEqual(countForTask(bot(100), ['wheat'], { progress: 0, total: 24 }, 4), 0);
});
