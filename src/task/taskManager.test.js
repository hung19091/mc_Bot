const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const taskManager = require('./taskManager');

function createBot() {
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
