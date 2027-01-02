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

test('countForTask：有耐久的東西照耐久算幾個＋1 個備用，不補成整組', () => {
    const { countForTask } = require('./steps');
    const registry = { itemsByName: { fishing_rod: { maxDurability: 64 } } };
    const bot = (owned) => ({ registry, inventory: { items: () => (owned ? [{ name: 'fishing_rod', count: 1 }].concat(Array(owned - 1).fill({ name: 'fishing_rod', count: 1 })) : []) } });
    const detail = {};
    assert.strictEqual(countForTask(bot(0), ['fishing_rod'], { progress: 0, total: 32 }, 1, detail), 2); // 1 把夠用＋1 把備用
    assert.strictEqual(detail.need, 1);
    assert.strictEqual(countForTask(bot(0), ['fishing_rod'], { progress: 14, total: 32 }), 2);
    assert.strictEqual(countForTask(bot(0), ['fishing_rod'], { progress: 0, total: 100 }), 3);  // 2 把＋1 把備用
    assert.strictEqual(countForTask(bot(1), ['fishing_rod'], { progress: 0, total: 32 }), 1);
    assert.strictEqual(countForTask(bot(2), ['fishing_rod'], { progress: 0, total: 32 }), 0);
    assert.strictEqual(countForTask(bot(0), ['fishing_rod'], null), 2);                         // 讀不到側邊欄：拿 2 把，不出錯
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

test('teleportAndConfirm：傳送慢也等到真的到了；收到「已抵達」算到；一直沒到就重送，送滿丟錯', async () => {
    const { EventEmitter } = require('node:events');
    const { Vec3 } = require('vec3');
    const { teleportAndConfirm } = require('./steps');
    const timing = { arriveWaitMs: 300, attempts: 2, movedDistance: 8, arrivedPattern: /已抵達/ };
    const makeBot = (onChat) => {
        const bot = new EventEmitter();
        bot.entity = { position: new Vec3(0, 64, 0) };
        bot.chats = [];
        bot.chat = (text) => { bot.chats.push(text); onChat(bot); };
        return bot;
    };
    // 慢慢傳送：送出 150ms 後才被拉到遠處（比步驟的 wait 50ms 久）
    const slow = makeBot((bot) => setTimeout(() => { bot.entity.position = new Vec3(-2865, 5, -2280); bot.emit('forcedMove'); }, 150));
    assert.strictEqual(await teleportAndConfirm(slow, '/warp x', 50, () => true, timing), '被傳送到別處');
    assert.deepStrictEqual(slow.chats, ['/warp x']);

    const here = makeBot((bot) => setTimeout(() => bot.emit('messagestr', '[系統] 已抵達 公共傳送點「x」', 'system'), 10));
    assert.match(await teleportAndConfirm(here, '/warp x', 0, () => true, timing), /已抵達/);

    const never = makeBot(() => {});
    await assert.rejects(teleportAndConfirm(never, '/warp x', 0, () => true, timing), /送了 2 次都沒傳送到/);
    assert.strictEqual(never.chats.length, 2);
    assert.strictEqual(never.listenerCount('forcedMove'), 0);
});
