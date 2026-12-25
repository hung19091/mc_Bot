const test = require('node:test');
const assert = require('node:assert');
const { ensureShard, parseShard } = require('./shard');

const FAST = { switchWaitMs: 50, settleMs: 0 };

test('parseShard：從側邊欄讀出分流編號，沒寫就是 null', () => {
    assert.strictEqual(parseShard(['你位於 分流37-主世界', '綠寶石 ＄1,118,058元']), 37);
    assert.strictEqual(parseShard(['▲ 你位於 分流 5-資源界']), 5);
    assert.strictEqual(parseShard(['任務 讀取中...']), null);
    assert.strictEqual(parseShard(undefined), null);
});

test('ensureShard：已經在那個分流不送指令；沒設定也不管', async () => {
    const bot = { chats: [], chat(text) { this.chats.push(text); } };
    assert.deepStrictEqual(await ensureShard(bot, 37, () => true, { readShard: () => 37, timing: FAST }), { ok: true });
    assert.deepStrictEqual(await ensureShard(bot, null, () => true, { readShard: () => 5, timing: FAST }), { ok: true });
    assert.deepStrictEqual(bot.chats, []);
});

test('ensureShard：不在就送 /ts 37，等側邊欄變成 37 才算切好', async () => {
    let shard = 12;
    const bot = { chats: [], chat(text) { this.chats.push(text); setTimeout(() => { shard = 37; }, 10); } };
    assert.deepStrictEqual(await ensureShard(bot, 37, () => true, { readShard: () => shard, timing: { ...FAST, switchWaitMs: 1000 } }), { ok: true });
    assert.deepStrictEqual(bot.chats, ['/ts 37']);
});

test('ensureShard：一直沒切過去就重送一次，還是不行回傳原因', async () => {
    const bot = { chats: [], chat(text) { this.chats.push(text); } };
    const result = await ensureShard(bot, 37, () => true, { readShard: () => 12, timing: FAST });
    assert.strictEqual(result.ok, false);
    assert.match(result.reason, /沒切到 37 分流.*12 分流/);
    assert.deepStrictEqual(bot.chats, ['/ts 37', '/ts 37']);
});
