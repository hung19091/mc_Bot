const test = require('node:test');
const assert = require('node:assert');
const { conciseChatText, chatToMaster, installChatGuard, CHAT_LIMIT } = require('./utils');

const withinLimit = (msg) => msg.length <= CHAT_LIMIT.chars && Buffer.byteLength(msg, 'utf8') <= CHAT_LIMIT.bytes;

test('conciseChatText：短訊息原樣；太長就截短在標點後，加「詳見小黑窗」，含前綴也放得進一則', () => {
    const prefix = '/m HIRO_QQX ';
    assert.deepStrictEqual(conciseChatText('短訊息', prefix), { text: '短訊息', cut: false });
    assert.deepStrictEqual(conciseChatText('第一行\n第二行'), { text: '第一行｜第二行', cut: false });

    const text = '可用指令：' + Array.from({ length: 40 }, (_, i) => `指令${i}（說明說明說明）`).join('、');
    const concise = conciseChatText(text, prefix);
    assert.ok(concise.cut);
    assert.ok(withinLimit(prefix + concise.text));
    assert.match(concise.text, /[、）]…（詳見小黑窗）$/);   // 在標點後斷
    assert.ok(text.startsWith(concise.text.replace('…（詳見小黑窗）', '')));
});

test('chatToMaster：只送一則，沒有標點的長字串也截到 768 bytes 以內', () => {
    const sent = [];
    chatToMaster({ chat: (msg) => sent.push(msg) }, '中'.repeat(600) + '🤖'.repeat(10));
    assert.strictEqual(sent.length, 1);
    assert.ok(sent[0].startsWith('/m ') && withinLimit(sent[0]));
});

test('installChatGuard：任何太長的訊息都只送精簡版，短的原樣送', () => {
    const sent = [];
    const bot = { chat: (msg) => sent.push(msg) };
    installChatGuard(bot);
    installChatGuard(bot); // 裝兩次也只包一層
    bot.chat('/warp HIRO_QQX_2');
    bot.chat('/m X ' + '字'.repeat(300));
    assert.strictEqual(sent[0], '/warp HIRO_QQX_2');
    assert.ok(withinLimit(sent[1]) && sent[1].endsWith('…（詳見小黑窗）'));
});

test('installChatGuard：createBot 當下還沒有 bot.chat，登入後才包上', () => {
    const { EventEmitter } = require('events');
    const sent = [];
    const bot = new EventEmitter();
    installChatGuard(bot);                      // 不能當掉
    bot.chat = (msg) => sent.push(msg);         // mineflayer 載入聊天功能
    bot.emit('login');
    bot.chat('/m X ' + '字'.repeat(300));
    assert.ok(withinLimit(sent[0]));
});
