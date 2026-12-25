const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { warpHome } = require('./home');

const FAST = { arriveWaitMs: 60, settleMs: 0 };

/** 假 BOT：onChat(bot, text, count) 決定送出指令後發生什麼。 */
function createBot(onChat) {
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(100, 64, 100) };
    bot.chats = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        setTimeout(() => onChat(bot, text, bot.chats.length), 5);
    };
    return bot;
}

test('warpHome：收到「已抵達」就算到了，只送一次', async () => {
    const bot = createBot((b) => b.emit('messagestr', '[系統] 已抵達 公共傳送點「家」，輸入 /backui 回程', 'system'));
    assert.strictEqual(await warpHome(bot, () => true, { command: '/warp 家', timing: FAST }), true);
    assert.deepStrictEqual(bot.chats, ['/warp 家']);
});

test('warpHome：沒有「已抵達」但被傳到遠處也算到了；原地被拉回不算', async () => {
    const far = createBot((b) => { b.entity.position = new Vec3(500, 70, 500); b.emit('forcedMove'); });
    assert.strictEqual(await warpHome(far, () => true, { command: '/homes a', timing: FAST }), true);

    const near = createBot((b) => { b.entity.position = new Vec3(101, 64, 100); b.emit('forcedMove'); });
    assert.strictEqual(await warpHome(near, () => true, { command: '/homes a', timing: { ...FAST, attempts: 1 } }), false);
});

test('warpHome：第一次沒到就重送，第二次到了', async () => {
    const bot = createBot((b, text, count) => {
        if (count === 2) b.emit('messagestr', '已抵達 公共傳送點', 'system');
    });
    assert.strictEqual(await warpHome(bot, () => true, { command: '/warp 家', timing: FAST }), true);
    assert.strictEqual(bot.chats.length, 2);
});

test('warpHome：送滿次數還沒到就通知，附上伺服器回覆；私訊和玩家聊天不算', async () => {
    const bot = createBot((b) => {
        b.emit('messagestr', '某人 -> 我 已抵達', 'system');
        b.emit('messagestr', '<某人> 已抵達', 'chat');
        b.emit('messagestr', '[系統] 傳送冷卻中', 'system');
    });
    const notes = [];
    const ok = await warpHome(bot, () => true, { command: '/warp 家', notify: (text) => notes.push(text), timing: FAST });
    assert.strictEqual(ok, false);
    assert.strictEqual(bot.chats.length, 3);
    assert.strictEqual(notes.length, 1);
    assert.match(notes[0], /送了 3 次 \/warp 家/);
    assert.match(notes[0], /傳送冷卻中/);
});

test('warpHome：停下就不再重送、不通知', async () => {
    let active = true;
    const bot = createBot(() => { active = false; });
    const notes = [];
    assert.strictEqual(await warpHome(bot, () => active, { command: '/warp 家', notify: (t) => notes.push(t), timing: FAST }), false);
    assert.strictEqual(bot.chats.length, 1);
    assert.deepStrictEqual(notes, []);
});

test('warpHome：/homes 回「傳送到 storage。」也算到了（本來就在那裡，沒移動）', async () => {
    const bot = createBot((b) => b.emit('messagestr', '傳送到 storage。', 'system'));
    assert.strictEqual(await warpHome(bot, () => true, { command: '/homes storage', timing: FAST }), true);
    assert.strictEqual(bot.chats.length, 1);
    // 玩家聊天裡提到「傳送到」不算
    const chat = createBot((b) => b.emit('messagestr', '[閒聊] <某人> 傳送到哪', 'system'));
    assert.strictEqual(await warpHome(chat, () => true, { command: '/homes storage', timing: { ...FAST, attempts: 1 } }), false);
});
