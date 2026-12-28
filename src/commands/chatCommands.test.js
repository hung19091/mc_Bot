const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMasterMessage, isMasterTeleportRequest } = require('./chatCommands');

const MASTER = 'HIRO_QQX';

test('accepts commands from the master private message format', () => {
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] go', 'system', MASTER), { command: 'go', text: 'go', args: '' });
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] STOP', 'system', MASTER), { command: 'stop', text: 'STOP', args: '' });
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 您] storage', 'system', MASTER), { command: 'storage', text: 'storage', args: '' });
    assert.equal(parseMasterMessage('[HIRO_QQX -> 你] throw', 'system', MASTER).command, 'throw');
});

test('sethome 可以不帶名稱，也可以帶名稱；寫成 set home 也認得', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', MASTER);
    assert.deepEqual(parse('sethome'), { command: 'sethome', text: 'sethome', args: '' });
    assert.deepEqual(parse('set home fish1'), { command: 'sethome', text: 'set home fish1', args: 'fish1' });
    assert.equal(parse('SetHome abc').args, 'abc');
    assert.equal(parse('sethome a b').command, null); // 名稱不能有空白
});

test('marks unknown master text as a non-command', () => {
    assert.deepEqual(parseMasterMessage('[HIRO_QQX -> 你] 你好', 'system', MASTER), { command: null, text: '你好', args: '' });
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

test('test 指令：關鍵字可以有空白，參數整段交給 masterCommands 拆秒數', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', MASTER);
    assert.deepEqual(parse('test 甜莓 30'), { command: 'test', text: 'test 甜莓 30', args: '甜莓 30' });
    assert.equal(parse('TEST 成熟收穫 甜莓').args, '成熟收穫 甜莓');
    assert.deepEqual(parse('test'), { command: 'test', text: 'test', args: '' });
});

test('wp 指令：名稱不能有空白，單打 wp 交給 masterCommands 回用法；舊的 warp 不再觸發', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', MASTER);
    assert.deepEqual(parse('wp HIRO_NAGA'), { command: 'warp', text: 'wp HIRO_NAGA', args: 'HIRO_NAGA' });
    assert.equal(parse('WP abc').args, 'abc');
    assert.deepEqual(parse('wp'), { command: 'warp', text: 'wp', args: '' });
    assert.equal(parse('wp a /op me').command, null); // 有空白就不認
    assert.equal(parse('warp HIRO_NAGA').command, null);
    assert.equal(parse('warp').command, null);
    assert.equal(parse('wpx').command, null);
});

test('payme 指令：payme 數字；單打 payme 交給 masterCommands 回用法；有空白夾帶不認', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', 'HIRO_QQX');
    assert.deepEqual(parse('payme 10000'), { command: 'payme', text: 'payme 10000', args: '10000' });
    assert.deepEqual(parse('PayMe'), { command: 'payme', text: 'PayMe', args: '' });
    assert.equal(parse('payme 1 /op me').command, null);
});

test('notify 指令：單打 notify 切換，notify on / off 直接指定', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', 'HIRO_QQX');
    assert.deepEqual(parse('notify'), { command: 'notify', text: 'notify', args: '' });
    assert.deepEqual(parse('notify ON'), { command: 'notify', text: 'notify ON', args: 'on' });
    assert.deepEqual(parse('Notify off'), { command: 'notify', text: 'Notify off', args: 'off' });
    assert.equal(parse('notify maybe').command, null);
});

test('bp 建築指令：子指令整段當參數；bpx 不算', () => {
    const parse = (text) => parseMasterMessage(`[HIRO_QQX -> 你] ${text}`, 'system', MASTER);
    assert.deepEqual(parse('bp'), { command: 'bp', text: 'bp', args: '' });
    assert.deepEqual(parse('bp test 5'), { command: 'bp', text: 'bp test 5', args: 'test 5' });
    assert.deepEqual(parse('BP load 小麥'), { command: 'bp', text: 'BP load 小麥', args: 'load 小麥' });
    assert.equal(parse('bpx').command, null);
});

test('parseCommandText：make／合成 帶參數', () => {
    const { parseCommandText } = require('./chatCommands');
    assert.deepStrictEqual(parseCommandText('make 中繼器 256'), { command: 'make', text: 'make 中繼器 256', args: '中繼器 256' });
    assert.deepStrictEqual(parseCommandText('合成 中繼器'), { command: 'make', text: '合成 中繼器', args: '中繼器' });
    assert.strictEqual(parseCommandText('make').args, '');
});

test('tptest 是瞬移測試指令', () => {
    assert.strictEqual(require('./chatCommands').parseCommandText('tptest').command, 'tptest');
});

test('sortsetup 可以帶一排幾個、幾排', () => {
    const { parseCommandText } = require('./chatCommands');
    assert.deepStrictEqual(parseCommandText('sortsetup'), { command: 'sortsetup', text: 'sortsetup', args: '' });
    assert.strictEqual(parseCommandText('sortsetup 6 4').args, '6 4');
    assert.strictEqual(parseCommandText('sortsetup 6').args, '6');
});

test('parseCommandText：fetch／取物 後面接物品名稱', () => {
    const { parseCommandText } = require('./chatCommands');
    assert.deepEqual(parseCommandText('fetch 鵝卵石'), { command: 'fetch', text: 'fetch 鵝卵石', args: '鵝卵石' });
    assert.deepEqual(parseCommandText('取物 raw_iron'), { command: 'fetch', text: '取物 raw_iron', args: 'raw_iron' });
    assert.strictEqual(parseCommandText('fetch').command, null);
});

test('standscan 可以帶半徑', () => {
    const { parseCommandText } = require('./chatCommands');
    assert.deepStrictEqual(parseCommandText('standscan'), { command: 'standscan', text: 'standscan', args: '' });
    assert.strictEqual(parseCommandText('standscan 48').args, '48');
});

test('parseCommandText／parseStorageTake：倉庫拿（stake）物品 [數量]，沒寫數量拿 64', () => {
    const { parseCommandText } = require('./chatCommands');
    const { parseStorageTake } = require('./masterCommands');
    assert.deepStrictEqual(parseCommandText('倉庫拿 線 10'), { command: 'stake', text: '倉庫拿 線 10', args: '線 10' });
    assert.strictEqual(parseCommandText('stake string').command, 'stake');
    assert.strictEqual(parseCommandText('倉庫拿').command, null);
    assert.deepStrictEqual(parseStorageTake('線 10'), { query: '線', amount: 10 });
    assert.deepStrictEqual(parseStorageTake('string'), { query: 'string', amount: 64 });
    assert.deepStrictEqual(parseStorageTake('蘋果 金 3'), { query: '蘋果 金', amount: 3 });
});
