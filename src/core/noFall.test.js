const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { installNoFall } = require('./noFall');

function fakeBot() {
    const bot = new EventEmitter();
    const sent = [];
    bot._client = { write: (name, params) => sent.push({ name, onGround: params.onGround, y: params.y }) };
    return { bot, sent };
}

test('防摔傷：往下掉超過 2 格就回報站在地上，之後從那裡重新算；往上、站著、轉頭不動', () => {
    const { bot, sent } = fakeBot();
    const nf = installNoFall(bot, { settings: { enabled: true, triggerBlocks: 2 } });
    const realLog = console.log;
    console.log = () => { };
    try {
        const move = (y, onGround = false) => bot._client.write('position', { x: 0, y, z: 0, onGround });
        move(70, true);
        move(71); move(72); // 跳起來
        move(71); move(70); // 比最高點低 2 格：還不到
        move(69.5);         // 低 2.5 格 → 站在地上
        move(68); move(67.4); // 從 69.5 重新算，低 2.1 格 → 再一次
        bot._client.write('look', { yaw: 0, pitch: 0, onGround: false });
        assert.deepStrictEqual(sent.map((p) => p.onGround), [true, false, false, false, false, true, false, true, false]);
        assert.strictEqual(nf.spoofed(), 2);
        // 被傳送後從新位置重新算
        move(100); bot.emit('forcedMove'); move(58);
        assert.strictEqual(sent[sent.length - 1].onGround, false);
        nf.remove();
        move(50);
        assert.strictEqual(sent[sent.length - 1].onGround, false);
    } finally {
        console.log = realLog;
    }
});

test('防摔傷：關掉就不包', () => {
    const { bot } = fakeBot();
    const write = bot._client.write;
    installNoFall(bot, { settings: { enabled: false } });
    assert.strictEqual(bot._client.write, write);
});
