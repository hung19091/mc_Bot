const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const config = require('../../config');
const { setHome, makeHomeName, isValidHomeName, HOME_CONFIG } = require('./homes');

test('自動取名：t + 月日時分；名稱只收英數底線', () => {
    assert.equal(makeHomeName(new Date(2026, 11, 5, 9, 7)), 't12050907');
    assert.equal(isValidHomeName('fish_1'), true);
    assert.equal(isValidHomeName('釣魚'), false);
    assert.equal(isValidHomeName('a'.repeat(17)), false);
});

test('sethome：送出指令，收集伺服器回覆，私訊主人 home 名稱', async () => {
    HOME_CONFIG.replyWaitMs = 20;
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(10.4, 64, -3.6) };
    bot.chats = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        bot.emit('messagestr', '[HIRO_QQX -> 你] 別的私訊', 'system');
        bot.emit('messagestr', '[系統] 已設定家 fish1', 'system');
    };
    const replies = [];
    await setHome(bot, 'fish1', (text) => replies.push(text));
    assert.deepEqual(bot.chats, [`${config.SET_HOME_COMMAND} fish1`]);
    assert.ok(replies[0].includes(`${config.HOME_COMMAND} fish1`));
    assert.match(replies[0], /已設定家 fish1/);
    assert.doesNotMatch(replies[0], /別的私訊/);
    assert.equal(bot.listenerCount('messagestr'), 0);

    await setHome(bot, '釣魚', (text) => replies.push(text));
    assert.match(replies[1], /只能用英文/);
    assert.equal(bot.chats.length, 1); // 名稱不合法就不送
});
