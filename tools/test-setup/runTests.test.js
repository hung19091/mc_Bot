const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { historyLine, appendHistory, readStats } = require('./runTests.cjs');

const output = (tests, fail, ms, extra = '') => `${extra}\nℹ tests ${tests}\nℹ pass ${tests - fail}\nℹ fail ${fail}\nℹ duration_ms ${ms}\n`;
const date = new Date(2026, 11, 27, 14, 5, 9);

test('readStats：讀出測試數、失敗數、秒數', () => {
    assert.deepStrictEqual(readStats(output(483, 0, 12151.7)), { tests: 483, fail: 0, seconds: 12.2 });
    assert.deepStrictEqual(readStats('沒東西'), { tests: null, fail: null, seconds: null });
});

test('historyLine：全過、只跑某幾個檔、並行失敗串聯通過、串聯也失敗都寫得清楚', () => {
    assert.strictEqual(historyLine({ mode: 'parallel', args: [], first: { code: 0, output: output(483, 0, 12151.7) }, date }),
        '[2026-12-27 14:05:09] ｜ 並行 ｜ 483 個 ｜ ✅ 全過 ｜ 12.2 秒');
    assert.match(historyLine({ mode: 'serial', args: ['src/sort/sort.test.js'], first: { code: 0, output: output(37, 0, 900) }, date }),
        /串聯 ｜ 37 個 ｜ ✅ 全過 ｜ 0.9 秒 ｜ 只跑 sort.test.js/);
    const failed = { code: 1, output: output(483, 1, 12000, 'test at src\\make\\makeItem.test.js:1:1') };
    assert.match(historyLine({ mode: 'parallel', args: [], first: failed, retry: { second: { code: 0, output: output(15, 0, 800) }, garbled: true }, date }),
        /❌ 失敗 1 ｜ 12 秒 ｜ 🔁 並行失敗（makeItem.test.js）［輸出亂掉］ → 串聯重跑通過（並行才有的問題）/);
    assert.match(historyLine({ mode: 'parallel', args: [], first: failed, retry: { second: { code: 1, output: output(15, 1, 800) }, garbled: false }, date }),
        /串聯重跑也失敗 1（真的壞了）/);
});

test('appendHistory：一次加一行，只留最近 20 行', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'testlog-')), 'logs', '測試紀錄.txt');
    try {
        for (let i = 1; i <= 25; i++) appendHistory(`第 ${i} 次`, file, 20);
        const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
        assert.strictEqual(lines.length, 20);
        assert.strictEqual(lines[0], '第 6 次');
        assert.strictEqual(lines[19], '第 25 次');
    } finally {
        fs.rmSync(path.dirname(path.dirname(file)), { recursive: true, force: true });
    }
});
