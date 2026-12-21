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

test('卡住判斷：20 分鐘沒動先從第一步重來，再 20 分鐘還沒動才跳過；進度一變或換任務就重新計時', () => {
    const { createStuckTracker } = require('./taskManager');
    const MIN = 60000;
    const tracker = createStuckTracker(20 * MIN, 2 * MIN);
    const watch = (key, progress, from, to) => { // 每 30 秒看一次，回傳期間的判定
        const results = [];
        for (let t = from; t <= to; t += MIN / 2) {
            const action = tracker.update(key, progress, t);
            if (action) results.push([action, t / MIN]);
        }
        return results;
    };
    assert.deepStrictEqual(watch('屍殼', 16, 0, 19.5 * MIN), []);
    assert.deepStrictEqual(watch('屍殼', 16, 20 * MIN, 39.5 * MIN), [['restart', 20]]); // 20 分鐘沒動：重來
    assert.deepStrictEqual(watch('屍殼', 16, 40 * MIN, 60 * MIN), [['skip', 40]]);      // 重來後再 20 分鐘：跳過
    assert.deepStrictEqual(watch('屍殼', 16, 60.5 * MIN, 80 * MIN), []);                 // 之後不再回報
    assert.strictEqual(tracker.update('屍殼', 17, 81 * MIN), null);                      // 進度動了，重新計時
    assert.deepStrictEqual(watch('屍殼', 17, 81.5 * MIN, 101 * MIN), [['restart', 101]]);
    assert.strictEqual(tracker.update('終界石', 4, 102 * MIN), null);                    // 換任務，重新計時
});

test('卡住判斷：斷線的空檔不算，重連後同一個任務接著算', () => {
    const { createStuckTracker } = require('./taskManager');
    const MIN = 60000;
    const tracker = createStuckTracker(20 * MIN, 2 * MIN);
    for (let t = 0; t <= 15 * MIN; t += MIN / 2) tracker.update('屍殼', 16, t);
    // 斷線 60 分鐘（沒在看），重連後再 5 分鐘就滿 20 分鐘
    assert.strictEqual(tracker.update('屍殼', 16, 75 * MIN), null);
    let action = null;
    for (let t = 75.5 * MIN; t <= 80 * MIN && !action; t += MIN / 2) action = tracker.update('屍殼', 16, t);
    assert.strictEqual(action, 'restart');
    assert.strictEqual(tracker.minutes(80 * MIN), 20);
});
