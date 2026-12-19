const test = require('node:test');
const assert = require('node:assert');
const { installPlayerInputSync, inputsFromControls } = require('./playerInput');

function createBot(newInputPacket) {
    const sent = [];
    const bot = {
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
        supportFeature: (name) => name === 'newPlayerInputPacket' && newInputPacket,
        _client: { write: (name, data) => sent.push({ name, data }) }
    };
    bot.setControlState = (control, state) => { bot.controlState[control] = state; };
    installPlayerInputSync(bot);
    return { bot, sent };
}

test('新版本：按著前進再按跳躍，伺服器收到完整的按鍵狀態（包含跳躍）', () => {
    const { bot, sent } = createBot(true);
    bot.setControlState('forward', true);
    bot.setControlState('jump', true);
    bot.setControlState('jump', true); // 沒變就不重送
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(sent[1], { name: 'player_input', data: { inputs: inputsFromControls(bot.controlState) } });
    assert.strictEqual(sent[1].data.inputs.jump, true);
    assert.strictEqual(sent[1].data.inputs.forward, true);
});

test('1.20.4：沒有 player_input 封包，不送', () => {
    const { bot, sent } = createBot(false);
    bot.setControlState('jump', true);
    assert.strictEqual(sent.length, 0);
});
