const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('node:events');
const nbt = require('prismarine-nbt');
const { Vec3 } = require('vec3');

const { describeItem, describeItems } = require('../sort/shulker');
const { itemsDelta } = require('../sort/sortItems');
const { estimateTps, installLagMonitor } = require('./lagMonitor');
const { installDeathLog } = require('./deathLog');
const { summarizeText, summaryLine, summarizePastDays } = require('./dailySummary');

const zh = { shulker_box: '界伏盒', red_shulker_box: '紅色界伏盒', end_stone: '終界石', dirt: '泥土', cobblestone: '鵝卵石', stone: '石頭', sand: '沙', gravel: '礫石', redstone: '紅石粉' };
const zhName = (id) => zh[id] || id;

function box(contents, name = 'shulker_box') {
    if (contents.length === 0) return { name, count: 1 };
    const entries = contents.map(([id, count], slot) => ({ Slot: nbt.byte(slot), id: nbt.string(`minecraft:${id}`), Count: nbt.byte(count) }));
    return { name, count: 1, nbt: nbt.comp({ BlockEntityTag: nbt.comp({ Items: nbt.list(nbt.comp(entries)) }) }) };
}

test('describeItem：界伏盒列出裡面裝的（同種合併、多的先、最多 5 種，其他寫還有幾種），空盒寫（空）', () => {
    assert.strictEqual(describeItem(box([['end_stone', 64], ['end_stone', 64]]), { zhName }), '界伏盒（終界石×128）');
    assert.strictEqual(describeItem(box([]), { zhName }), '界伏盒（空）');
    const mixed = box([['dirt', 10], ['cobblestone', 64], ['stone', 5], ['sand', 3], ['gravel', 2], ['redstone', 1], ['end_stone', 1]], 'red_shulker_box');
    assert.strictEqual(describeItem(mixed, { zhName }), '紅色界伏盒（鵝卵石×64、泥土×10、石頭×5、沙×3、礫石×2…還有 2 種）');
    assert.strictEqual(describeItem({ name: 'redstone', count: 64 }, { zhName }), '紅石粉×64');
    assert.strictEqual(describeItems([{ name: 'redstone', count: 64 }, { name: 'redstone', count: 10 }, box([])], { zhName }), '紅石粉×74、界伏盒（空）');
});

test('itemsDelta：一般物品算數量差，界伏盒照內容一個一個比（空盒和裝東西的分得出來）', () => {
    const full = box([['end_stone', 64]]);
    const before = [{ name: 'end_stone', count: 128 }, full, box([])];
    const after = [{ name: 'end_stone', count: 64 }, box([])];
    const { gone, got } = itemsDelta(before, after);
    assert.match(gone, /×64/);
    assert.match(gone, /\(|（/); // 裝終界石的界伏盒少了
    assert.ok(!/空/.test(gone)); // 空盒還在
    assert.strictEqual(got, '');
});

test('estimateTps：遊戲刻數 ÷ 真實秒數；資料不到 20 秒不算', () => {
    const samples = [{ at: 0, age: 1000 }, { at: 30000, age: 1000 + 300 }];
    assert.strictEqual(estimateTps(samples, 30000), 10);
    assert.strictEqual(estimateTps([{ at: 0, age: 0 }, { at: 10000, age: 200 }], 10000), null);
});

test('LAG 偵測：TPS 連續兩次低於 15 才印「伺服器變慢」，恢復印一次；換分流（世界時間跳了）重新算', () => {
    const bot = new EventEmitter();
    bot.time = { age: 0 };
    const logs = [];
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    const monitor = installLagMonitor(bot, { log: (t) => logs.push(t), config: { checkMs: 1e9, localTickMs: 1e9 } });
    try {
        const feed = (seconds, tps) => {
            for (let i = 0; i < seconds; i++) {
                now += 1000;
                bot.time.age += tps;
                bot.emit('time');
            }
        };
        feed(30, 10);
        monitor.check();
        assert.strictEqual(logs.length, 0); // 第一次低，還不印
        feed(30, 10);
        monitor.check();
        assert.match(logs[0], /伺服器變慢：TPS 約 10/);
        bot.time.age += 5_000_000; // 換分流
        bot.emit('time');
        feed(60, 20);
        monitor.check();
        assert.match(logs[1], /伺服器恢復：TPS 約 20/);
        assert.strictEqual(logs.length, 2);
    } finally {
        Date.now = realNow;
        monitor.remove();
    }
});

test('死亡記錄：記死前的掉血（被誰打、掉多少）、附近生物、身上物品，存成一份檔案', async () => {
    const bot = new EventEmitter();
    bot.username = 'HIRO_NAGA';
    bot.health = 20;
    bot.food = 18;
    bot.entity = { position: new Vec3(0, 64, 0) };
    bot.game = { dimension: 'overworld' };
    const slime = { name: 'slime', position: new Vec3(2, 64, 0) };
    bot.entities = { 1: bot.entity, 2: slime };
    bot.inventory = { items: () => [{ name: 'cooked_beef', count: 10 }] };
    const written = [];
    const log = installDeathLog(bot, { getMode: () => 'sort' }, { config: { writeDelayMs: 5 }, writeEventLog: (folder, name, content) => { written.push({ folder, content }); return 'x'; } });
    const logs = [];
    const realLog = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    try {
        bot.emit('entityHurt', bot.entity, slime);
        bot.health = 14;
        bot.emit('health');
        bot.emit('entityHurt', bot.entity, slime);
        bot.health = 0;
        bot.emit('health');
        bot.emit('death');
        await new Promise((r) => setTimeout(r, 30));
    } finally {
        console.log = realLog;
        log.remove();
    }
    assert.ok(logs.some((t) => /💀 \[死亡\] BOT 死了（最後：被 slime 打）/.test(t)));
    assert.strictEqual(written[0].folder, '死亡');
    assert.match(written[0].content, /血量 20 → 14（-6），被 slime 打/);
    assert.match(written[0].content, /在做：sort/);
    assert.match(written[0].content, /附近 16 格：slime（2\.0 格）/);
});

test('每日摘要：從記錄檔數出任務、收入、死亡…；啟動時補上還沒摘要的舊日子，今天的不算', () => {
    const text = [
        '[01:00:00.000] 📋 [任務] 開始執行：A',
        '[01:00:01.000] 💵 [收入] 任務A +1000 本金 900 加碼 100 餘額 5000',
        '[01:00:02.000] 💵 [收入] 任務B +2500 餘額 7500',
        '[01:00:03.000] ⏭️ [任務] 設定為跳過：C',
        '[01:00:04.000] 🧊 [任務] D 進度 20 分鐘都沒動，判定卡住，準備跳過',
        '[01:00:05.000] 💀 [死亡] BOT 死了（最後被 slime 打）',
        '[01:00:05.000] 💀 [任務] BOT 死亡（第 1 次），重生後從第一步重新開始',
        '[01:00:06.000] 🐌 [LAG] 伺服器變慢：TPS 約 10'
    ].join('\n');
    const s = summarizeText(text);
    assert.deepStrictEqual([s.started, s.done, s.income, s.skipped, s.stuck, s.deaths, s.serverSlow], [1, 2, 3500, 1, 1, 1, 1]);
    assert.match(summaryLine('2026-12-26', s), /^2026-12-26｜任務完成 2（開始 1、跳過 1、卡住 1）｜收入 \+3,500｜死亡 1/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-'));
    fs.writeFileSync(path.join(dir, '2026-12-24.txt'), text);
    fs.writeFileSync(path.join(dir, '2026-12-25.txt'), text);
    fs.writeFileSync(path.join(dir, '2026-12-26.txt'), text);
    assert.deepStrictEqual(summarizePastDays({ dir, today: '2026-12-26' }), ['2026-12-24', '2026-12-25']);
    assert.deepStrictEqual(summarizePastDays({ dir, today: '2026-12-27' }), ['2026-12-26']); // 摘要過的不重複
    assert.strictEqual(fs.readFileSync(path.join(dir, '每日摘要.txt'), 'utf8').trim().split('\n').length, 3);
});

test('精簡舊記錄檔：拉霸動畫每抽留一行、Chunk size 粒子刪掉、爆炸 10 秒內留一行；收入和其他行一行都不動；再跑一次不變', () => {
    const { slimLogText } = require('./logSlim');
    const spin = [];
    for (let i = 0; i < 20; i++) {
        spin.push('[01:00:00.000] 🎰 [抽獎] 標題(subtitle)：§f§k88§f§k88§f§k88', '[01:00:00.050] 🎰 [抽獎] 標題(title)：§a拉霸中 (1/5)');
    }
    spin.push('[01:00:02.000] 🎰 [抽獎] 標題(subtitle)：§8§l✖ (x0.2) §8§l✖', '[01:00:02.050] 🎰 [抽獎] 標題(title)：§8§l煤炭級');
    const text = [
        '[01:00:00.000] 📋 [任務] 開始執行：【農場 IV】／收成',
        ...spin,
        '[01:00:03.000] Chunk size is 82 but only 46 was read ; partial packet : {"name":"world_particles"}',
        '[01:00:04.000] Chunk size is 99 but only 50 was read ; partial packet : {"name":"explosion","params":{"x":10.5,"y":64,"z":-3.2}}',
        '[01:00:05.000] Chunk size is 99 but only 50 was read ; partial packet : {"name":"explosion","params":{"x":10.5,"y":64,"z":-3.2}}',
        '    槽  1 ｜ Diamond Shovel x1（diamond_shovel）',
        '[01:00:06.000] 💵 [收入] 【農場 IV】 +5592 餘額 3139528',
        ''
    ].join('\n');
    const r = slimLogText(text);
    assert.deepStrictEqual(r.text.split('\n'), [
        '[01:00:00.000] 📋 [任務] 開始執行：【農場 IV】／收成',
        '[01:00:02.050] 🎰 [抽獎] 第 1/5 抽：煤炭級（✖ (x0.2) ✖）',
        '[01:00:04.000] 💥 [爆炸] 偵測到附近有爆炸（10, 64, -4）',
        '    槽  1 ｜ Diamond Shovel x1（diamond_shovel）',
        '[01:00:06.000] 💵 [收入] 【農場 IV】 +5592 餘額 3139528',
        ''
    ]);
    assert.strictEqual(slimLogText(r.text).text, r.text);
});
