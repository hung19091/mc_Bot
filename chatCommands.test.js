const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMasterMessage, isMasterTeleportRequest } = require('./chatCommands');

const MASTER = 'HIRO_QQX';

test('accepts commands from the master private message format', () => {
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] go', 'system', MASTER), { command: 'go', text: 'go' });
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] STOP', 'system', MASTER), { command: 'stop', text: 'STOP' });
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 您] storage', 'system', MASTER), { command: 'storage', text: 'storage' });
    assert.equal(parseMasterMessage('[HIRO_QQX -> 你] throw', 'system', MASTER).command, 'throw');
});

test('marks unknown master text as a non-command', () => {
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] 你好', 'system', MASTER), { command: null, text: '你好' });
    // 以前用 includes 判斷，「let's go home」也會啟動
    assert.equal(parseMasterMessage("[HIRO_QQX -> 你] let's go home", 'system', MASTER).command, null);
});

test('rejects messages that are not private messages from the master', () => {
    const rejected = [
        ['[Someone -> 你] go', 'system'],              // 別人私訊
        ['[HIRO_QQX_2 -> 你] go', 'system'],           // 名字相似
        ['[你 -> HIRO_QQX] go', 'system'],             // BOT 自己的回顯
        ['<Someone> [HIRO_QQX -> 你] go', 'system'],   // 公頻偽造
        ['[村民] Someone: HIRO_QQX w stop', 'system'], // 舊判斷會誤中
        ['[HIRO_QQX -> 你] go', 'chat'],               // 非系統訊息
        ['HIRO_QQX 請求傳送到你這裡 tpa', 'system']
    ];
    for (const [msg, position] of rejected) {
        assert.equal(parseMasterMessage(msg, position, MASTER), null, msg);
    }
});

test('auto-accepts teleport requests only from the master', () => {
    const accept = (msg, position = 'system') => isMasterTeleportRequest(msg, position, MASTER);

    assert.equal(accept('[系統] HIRO_QQX 想要你傳送到 該玩家 的位置'), true); // tpahere 實際格式
    assert.equal(accept('[系統] HIRO_QQX 想要傳送到 你 的位置'), true);       // tpa 推測格式

    assert.equal(accept('[系統] Someone 想要你傳送到 該玩家 的位置'), false);
    assert.equal(accept('[系統] HIRO_QQX_2 想要你傳送到 該玩家 的位置'), false);
    assert.equal(accept('<Someone> [系統] HIRO_QQX 想要你傳送到 該玩家 的位置'), false);
    assert.equal(accept('Someone: HIRO_QQX 請求傳送 tpa'), false);
    assert.equal(accept('可點擊按鈕 --> [接受] [拒絕]'), false);
    assert.equal(accept('[系統] HIRO_QQX 想要你傳送到 該玩家 的位置', 'chat'), false);
});
