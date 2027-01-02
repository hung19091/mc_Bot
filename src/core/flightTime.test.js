const test = require('node:test');
const assert = require('node:assert');
const { parseFlightTime, isFlightTimeEmpty, describeFlightTime } = require('./flightTime');

test('parseFlightTime：讀出天數、剩下的秒數、上限（有千分位逗號）', () => {
    const lines = ['▲ 你位於 分流62-主世界', '綠寶石 ＄40,164,811元', '▲ 領地飛行 0 天 2,373/2,520秒', '▲ 任務 【釣魚】'];
    assert.deepStrictEqual(parseFlightTime(lines), { days: 0, seconds: 2373, max: 2520 });
    assert.deepStrictEqual(parseFlightTime(['▲ 領地飛行 3 天 6/1,800秒']), { days: 3, seconds: 6, max: 1800 });
    assert.strictEqual(parseFlightTime(['▲ 銀行: /bank']), null);
    assert.strictEqual(parseFlightTime(null), null);
});

test('isFlightTimeEmpty：0 天 0 秒才算用完；還有存的天數不算；讀不到是 null', () => {
    assert.strictEqual(isFlightTimeEmpty({ days: 0, seconds: 0, max: 2520 }), true);
    assert.strictEqual(isFlightTimeEmpty({ days: 0, seconds: 6, max: 1800 }), false);
    assert.strictEqual(isFlightTimeEmpty({ days: 1, seconds: 0, max: 2520 }), false);
    assert.strictEqual(isFlightTimeEmpty(null), null);
    assert.strictEqual(describeFlightTime({ days: 0, seconds: 2373, max: 2520 }), '0 天 2,373/2,520 秒');
});
