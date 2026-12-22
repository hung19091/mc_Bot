const test = require('node:test');
const assert = require('node:assert');
const { splitChatText, chatToMaster, CHAT_LIMIT } = require('./utils');

test('splitChatText：每段加上 /m 前綴都不超過字數和 bytes 上限，在標點後斷開，內容不掉', () => {
    const prefix = '/m HIRO_QQX ';
    const text = '可用指令：' + Array.from({ length: 40 }, (_, i) => `指令${i}（說明說明說明）`).join('、');
    const parts = splitChatText(text, prefix);
    assert.ok(parts.length > 1);
    for (const part of parts) {
        assert.ok(Buffer.byteLength(prefix + part, 'utf8') <= CHAT_LIMIT.bytes);
        assert.ok((prefix + part).length <= CHAT_LIMIT.chars);
    }
    assert.strictEqual(parts.join(''), text);
    assert.ok(parts.slice(0, -1).every((part) => /[、）]$/.test(part))); // 都在標點後斷
    assert.deepStrictEqual(splitChatText('短訊息'), ['短訊息']);
    assert.deepStrictEqual(splitChatText('第一行\n第二行'), ['第一行', '第二行']);
});

test('chatToMaster：沒有標點的長字串也硬切，每則都在 768 bytes 以內', () => {
    const sent = [];
    chatToMaster({ chat: (text) => sent.push(text) }, '中'.repeat(600) + '🤖'.repeat(10));
    assert.ok(sent.length >= 3);
    assert.ok(sent.every((msg) => msg.startsWith('/m ') && Buffer.byteLength(msg, 'utf8') <= 768));
    assert.strictEqual(sent.map((msg) => msg.replace(/^\/m \S+ /, '')).join(''), '中'.repeat(600) + '🤖'.repeat(10));
});
