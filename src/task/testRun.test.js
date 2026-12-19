const test = require('node:test');
const assert = require('node:assert');
const { findTestRules, resolveSeconds, TEST_CONFIG } = require('./testRun');

const RULES = [
    { match: '擊殺 苦力怕', steps: [{ attack: ['creeper'] }] },
    { match: '苦力怕', steps: [{ cmd: '/warp A' }] },
    { match: '成熟收穫 甜莓', steps: [{ harvest: ['sweet_berry_bush'] }] },
    { match: '甜莓派', skip: true },               // 沒有 steps 的不算
    { match: ['合成', '終界石'], steps: [{ dig: ['end_stone'] }] }
];

test('findTestRules：match 含關鍵字，或關鍵字含整條 match；照順序、跳過 skip', () => {
    assert.deepStrictEqual(findTestRules(RULES, '甜莓').map((r) => r.match), ['成熟收穫 甜莓']);
    assert.deepStrictEqual(findTestRules(RULES, '苦力怕').map((r) => r.match), ['擊殺 苦力怕', '苦力怕']);
    assert.deepStrictEqual(findTestRules(RULES, '成熟收穫甜莓').map((r) => r.match), ['成熟收穫 甜莓']);
    assert.strictEqual(findTestRules(RULES, '合成 終界石').length, 1); // 陣列 match
    assert.deepStrictEqual(findTestRules(RULES, '不存在'), []);
    assert.deepStrictEqual(findTestRules(RULES, '  '), []);
});

test('resolveSeconds：沒寫用預設 60，太長截到上限', () => {
    assert.strictEqual(resolveSeconds(''), TEST_CONFIG.defaultSeconds);
    assert.strictEqual(resolveSeconds('30'), 30);
    assert.strictEqual(resolveSeconds('999999'), TEST_CONFIG.maxSeconds);
    assert.strictEqual(resolveSeconds('0'), TEST_CONFIG.defaultSeconds);
});
