const test = require('node:test');
const assert = require('node:assert');
const { logFileName, formatLogLine } = require('./logFile');

test('記錄檔名是本機日期，個位數補 0', () => {
    assert.strictEqual(logFileName(new Date(2026, 0, 5, 23, 59)), '2026-01-05.txt');
    assert.strictEqual(logFileName(new Date(2026, 11, 20, 0, 1)), '2026-12-20.txt');
});

test('每行前面加時間；錯誤輸出標 [錯誤]；去掉顏色碼', () => {
    const date = new Date(2026, 11, 20, 9, 5, 7, 42);
    assert.strictEqual(formatLogLine('🔌 [斷線] 連線結束', { date }), '[09:05:07.042] 🔌 [斷線] 連線結束');
    assert.strictEqual(formatLogLine('Error: read ECONNRESET', { error: true, date }), '[09:05:07.042] [錯誤] Error: read ECONNRESET');
    assert.strictEqual(formatLogLine('\x1b[31m紅字\x1b[0m', { date }), '[09:05:07.042] 紅字');
});

test('writeEventLog：存到 logs/資料夾/日期_時分秒_名稱.txt，檔名去掉不能用的字', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { writeEventLog } = require('./logFile');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-log-'));
    const file = writeEventLog('卡住', '【奇幻遭遇】傳奇木乃伊／擊殺 屍殼', '內容', { dir, date: new Date(2026, 11, 21, 18, 42, 5) });
    assert.strictEqual(path.basename(file), '2026-12-21_184205_【奇幻遭遇】傳奇木乃伊／擊殺_屍殼.txt');
    assert.strictEqual(path.basename(path.dirname(file)), '卡住');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '內容');
    fs.rmSync(dir, { recursive: true, force: true });
});
