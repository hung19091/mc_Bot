const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseClockMinutes, isDiamondTime, quotaDecision, countDoneToday, DIAMOND_SEEN_MS } = require('./dailyQuota');
const { logFileName } = require('../core/logFile');
const { parseTaskSidebar } = require('./taskInfo');

const at = (h, m) => new Date(2026, 11, 27, h, m);

test('parseClockMinutes：22:00 → 1320，寫錯回傳 null', () => {
    assert.strictEqual(parseClockMinutes('22:00'), 1320);
    assert.strictEqual(parseClockMinutes('9:30'), 570);
    assert.strictEqual(parseClockMinutes('25:00'), null);
    assert.strictEqual(parseClockMinutes('晚上十點'), null);
});

test('isDiamondTime：過了 22:00 才算；側邊欄一小時內看過提示也算', () => {
    assert.strictEqual(isDiamondTime(at(21, 59), '22:00'), false);
    assert.strictEqual(isDiamondTime(at(22, 0), '22:00'), true);
    assert.strictEqual(isDiamondTime(at(23, 59), '22:00'), true);
    // 午夜後換一天：照時間不算，但剛在側邊欄看過「鑽石時段加成中」還算
    assert.strictEqual(isDiamondTime(at(0, 10), '22:00'), false);
    assert.strictEqual(isDiamondTime(at(0, 10), '22:00', at(0, 3).getTime()), true);
    assert.strictEqual(isDiamondTime(at(2, 0), '22:00', at(2, 0).getTime() - DIAMOND_SEEN_MS - 1), false);
    // 設定寫錯：只靠側邊欄
    assert.strictEqual(isDiamondTime(at(23, 0), 'abc'), false);
});

test('quotaDecision：解到 110 個且不是鑽石時段就先不接', () => {
    const base = { limit: 120, reserve: 10, start: '22:00' };
    assert.strictEqual(quotaDecision({ ...base, done: 109, diamond: false }).take, true);
    const hold = quotaDecision({ ...base, done: 110, diamond: false });
    assert.strictEqual(hold.take, false);
    assert.match(hold.reason, /110 個.*剩下 10 個留給鑽石時段，22:00 後再接/);
    assert.strictEqual(quotaDecision({ ...base, done: 115, diamond: true }).take, true);
    assert.strictEqual(quotaDecision({ ...base, done: 118, reserve: 0, diamond: false }).take, true);
});

test('countDoneToday：數今天記錄檔裡的「💵 [收入]」，沒有檔案算 0', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
    try {
        const now = at(21, 0);
        assert.strictEqual(countDoneToday({ dir, now }), 0);
        const file = path.join(dir, logFileName(now));
        fs.writeFileSync(file, [
            '[20:01:00.000] 💵 [收入] 【銅製工藝】 IV +6222 餘額 1',
            '[20:02:00.000] ✨ [任務] 目前沒有任務，嘗試接取...',
            '[20:30:00.000] 💵 [收入] 【萬物工程 IV】 +19200 餘額 2',
            ''
        ].join('\n'));
        assert.strictEqual(countDoneToday({ dir, now }), 2);
        fs.appendFileSync(file, '[20:40:00.000] 💵 [收入] 【終界皆可農 IV】 +18586 餘額 3\n');
        assert.strictEqual(countDoneToday({ dir, now }), 3); // 檔案變大會重數
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('parseTaskSidebar 讀出獎勵後面的時段加成', () => {
    const info = parseTaskSidebar(['▲ 任務 【萬物工程 IV】', '目標: 破壞 任何方塊 420 / 512', '獎勵: ＄19,200元 鑽石時段加成中']);
    assert.strictEqual(info.bonus, '鑽石');
    assert.strictEqual(info.reward, 19200);
    assert.strictEqual(parseTaskSidebar(['▲ 任務 【銅製工藝】 IV', '獎勵: ＄6,222元']).bonus, null);
});
