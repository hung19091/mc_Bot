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

const waitFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('任務中死亡：重生後 /back；停止後不再處理', async () => {
    taskManager.DEATH_RECOVERY.backDelayMs = 10;
    const bot = createBot();
    let active = true;
    const remove = taskManager.installDeathRecovery(bot, () => active);

    bot.emit('spawn'); // 沒死過的 spawn 不理
    await waitFor(30);
    assert.deepStrictEqual(bot.chats, []);

    bot.emit('death');
    bot.emit('spawn');
    await waitFor(30);
    assert.ok(bot.chats.includes('/back'));
    assert.ok(bot.chats.some((text) => text.includes('已 /back 回去繼續')));

    remove();
    bot.chats.length = 0;
    bot.emit('death');
    bot.emit('spawn');
    await waitFor(30);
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

test('短時間內死太多次：私訊主人，不再 /back', async () => {
    taskManager.DEATH_RECOVERY.backDelayMs = 10;
    const bot = createBot();
    const remove = taskManager.installDeathRecovery(bot, () => true);

    for (let i = 0; i < taskManager.DEATH_RECOVERY.maxDeaths - 1; i++) {
        bot.emit('death');
        bot.emit('spawn');
        await waitFor(30);
    }
    bot.chats.length = 0;
    bot.emit('death');
    bot.emit('spawn');
    await waitFor(30);
    assert.ok(bot.chats.some((text) => text.includes('已關閉任務模式')));
    assert.ok(!bot.chats.includes('/back'));
    remove();
});
