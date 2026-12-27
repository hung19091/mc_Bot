const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const taskManager = require('./taskManager');
const { setMasterNotify } = require('../core/utils');

function createBot() {
    setMasterNotify(true); // 這些測試要檢查私訊內容，把主動私訊打開（預設關閉）
    const bot = new EventEmitter();
    bot.chats = [];
    bot.chat = (text) => bot.chats.push(text);
    return bot;
}


test('任務中死亡：不送 /back，要求從第一步重來；移除監聽後不再處理', () => {
    const bot = createBot();
    let active = true;
    const remove = taskManager.installDeathRecovery(bot, () => active);

    bot.emit('death');
    assert.ok(taskManager.isRestartRequested());
    assert.ok(!bot.chats.includes('/back'));
    assert.ok(bot.chats.some((text) => text.includes('從第一步')));

    remove();
    bot.chats.length = 0;
    bot.emit('death');
    assert.deepStrictEqual(bot.chats, []);
    active = false;
});

test('跳過次數用完：記下 10 分鐘內不再 /qskip，其他訊息不理', () => {
    const bot = createBot();
    const remove = taskManager.installSkipWatcher(bot, () => true);

    bot.emit('messagestr', '[任務] 任務 冷卻中... 00:58');
    assert.ok(taskManager.getSkipBlockedUntil() <= Date.now());

    bot.emit('messagestr', '[任務] 您沒有任務跳過次數了！');
    const blockedMs = taskManager.getSkipBlockedUntil() - Date.now();
    assert.ok(blockedMs > taskManager.TASK_CONFIG.skipExhaustedRetryMs - 1000);
    assert.ok(blockedMs <= taskManager.TASK_CONFIG.skipExhaustedRetryMs);
    remove();
});

test('短時間內死太多次：私訊主人並關掉任務模式', () => {
    const bot = createBot();
    const remove = taskManager.installDeathRecovery(bot, () => true);

    for (let i = 0; i < taskManager.DEATH_RECOVERY.maxDeaths - 1; i++) bot.emit('death');
    bot.chats.length = 0;
    bot.emit('death');
    assert.ok(bot.chats.some((text) => text.includes('已關閉任務模式')));
    remove();
});

test('dig 回報工具壞了：要求補給並從第一步重來', () => {
    const bot = createBot();
    const { NEED_TOOL_EVENT } = require('./harvest');
    const remove = taskManager.installToolWatcher(bot, () => true);
    bot.emit(NEED_TOOL_EVENT, { block: 'netherrack' });
    assert.ok(taskManager.isRestartRequested());
    assert.ok(taskManager.isResupplyRequested());
    remove();
});

test('harvest 指定的工具（剪刀）壞了：從第一步重來，交給 take 步驟重借', () => {
    const bot = createBot();
    const { NEED_TOOL_EVENT } = require('./harvest');
    const remove = taskManager.installToolWatcher(bot, () => true);
    bot.emit(NEED_TOOL_EVENT, { block: 'vine', tool: 'shears' });
    assert.ok(taskManager.isRestartRequested());
    assert.deepStrictEqual(taskManager.isResupplyRequested(), { tool: 'shears' });
    remove();
});

test('卡住判斷：同一個任務進度 20 分鐘沒動才算卡住，只回報一次；進度一變或換任務就重新計時', () => {
    const { createStuckTracker } = require('./taskManager');
    const MIN = 60000;
    const tracker = createStuckTracker(20 * MIN, 2 * MIN);
    const watch = (key, progress, from, to) => { // 每 30 秒看一次，回傳判定為卡住的時間（分鐘）
        const hits = [];
        for (let t = from; t <= to; t += MIN / 2) if (tracker.update(key, progress, t)) hits.push(t / MIN);
        return hits;
    };
    assert.deepStrictEqual(watch('屍殼', 16, 0, 19.5 * MIN), []);
    assert.deepStrictEqual(watch('屍殼', 16, 20 * MIN, 60 * MIN), [20]); // 20 分鐘沒動；同一段只回報一次
    assert.strictEqual(tracker.update('屍殼', 17, 61 * MIN), false);     // 進度動了，重新計時
    assert.deepStrictEqual(watch('屍殼', 17, 61.5 * MIN, 81 * MIN), [81]);
    assert.strictEqual(tracker.update('終界石', 4, 82 * MIN), false);    // 換任務，重新計時
    assert.strictEqual(tracker.minutes(90 * MIN), 8);
});

test('卡住判斷：斷線的空檔不算，重連後同一個任務接著算', () => {
    const { createStuckTracker } = require('./taskManager');
    const MIN = 60000;
    const tracker = createStuckTracker(20 * MIN, 2 * MIN);
    for (let t = 0; t <= 15 * MIN; t += MIN / 2) tracker.update('屍殼', 16, t);
    // 斷線 60 分鐘（沒在看），重連後再 5 分鐘就滿 20 分鐘
    assert.strictEqual(tracker.update('屍殼', 16, 75 * MIN), false);
    let hit = false;
    for (let t = 75.5 * MIN; t <= 80 * MIN && !hit; t += MIN / 2) hit = tracker.update('屍殼', 16, t);
    assert.strictEqual(hit, true);
    assert.strictEqual(tracker.minutes(80 * MIN), 20);
});

test('重開後還有借來的東西：任務進行中、有任務可接就不去還；冷卻中先還再回家，同一批只試一次', async () => {
    const { trackBorrowed, getBorrowed } = require('../core/items');
    const bot = createBot();
    bot.inventory = { items: () => [] }; // 東西都用完了：歸還直接跳過、算還完
    const notices = { once: () => {} };
    let homes = 0;
    const goHome = async () => { homes++; };
    try {
        trackBorrowed([{ chest: [1, 64, 2], names: ['fishing_rod'], warp: '/warp a' }]);
        for (const status of ['active', 'available', 'loading']) {
            assert.strictEqual(await taskManager.returnWhileIdle(bot, { status }, () => true, notices, { goHome }), false);
        }
        assert.strictEqual(getBorrowed().length, 1);
        assert.strictEqual(await taskManager.returnWhileIdle(bot, { status: 'cooldown' }, () => true, notices, { goHome }), true);
        assert.strictEqual(homes, 1);
        assert.strictEqual(getBorrowed().length, 0); // 還完清掉
        assert.strictEqual(await taskManager.returnWhileIdle(bot, { status: 'cooldown' }, () => true, notices, { goHome }), false);
    } finally {
        trackBorrowed([]);
    }
});
