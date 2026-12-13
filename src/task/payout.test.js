const test = require('node:test');
const assert = require('node:assert');
const { describeResult } = require('./payout');

const info = { taskName: '【銅製工藝】 IV', reward: 6222 };

test('有本金時拆成本金＋加碼', () => {
    assert.strictEqual(
        describeResult(info, 1000000, 1010000),
        '✅ 任務 【銅製工藝】 IV 完成，綠寶石 +10,000（本金 6,222＋加碼 3,778），餘額 1,010,000。'
    );
});

test('收入少於本金時不拆', () => {
    assert.match(describeResult(info, 1000000, 1003000), /\+3,000，餘額/);
});

test('沒增加或讀不到餘額時說明原因', () => {
    assert.match(describeResult(info, 1000000, 1000000), /沒有增加/);
    assert.match(describeResult(info, null, 1000000), /讀不到綠寶石餘額/);
});
