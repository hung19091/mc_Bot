const test = require('node:test');
const assert = require('node:assert');
const { parseTaskSidebar, findTaskRule, isSameTask } = require('./taskInfo');
const { toMinecraftAngles, fromMinecraftAngles } = require('../core/utils');
const TASKS = require('../../tasks');

// 實際 board 指令印出的側邊欄
const ACTIVE_LINES = [
    '▲ 你位於 分流37-主世界',
    '▲ 銀行: /bank',
    '綠寶石 ＄1,118,058元',
    '村民錠 0個, 每個＄194,285元',
    '',
    '▲ 領地飛行 0 天 1,800/1,800秒',
    '',
    '▲ 任務 【銅製工藝】 IV',
    '目標: 合成物品時消耗 銅製物品 0 / 128',
    '獎勵: ＄6,222元',
    '期限: 1:53:25 下個任務 08:26',
    '/qskip 跳過任務剩餘5次',
    '',
    '可使用 /info 開關這個視窗'
];

test('parseTaskSidebar 解析進行中的任務、進度、本金與餘額', () => {
    assert.deepStrictEqual(parseTaskSidebar(ACTIVE_LINES), {
        status: 'active',
        taskName: '【銅製工藝】 IV',
        target: '合成物品時消耗 銅製物品 0 / 128',
        targetName: '合成物品時消耗 銅製物品',
        progress: 0,
        total: 128,
        reward: 6222,
        emeralds: 1118058
    });
});

test('parseTaskSidebar 認得可接取、冷卻中與沒有任務行', () => {
    const available = parseTaskSidebar(['▲ 任務 尚無任務 可接取', '目標: 蹲下+左鍵 接取新任務', '獎勵: -']);
    assert.strictEqual(available.status, 'available');
    assert.strictEqual(available.reward, null);

    assert.strictEqual(parseTaskSidebar(['▲ 任務 尚無任務', '目標: -']).status, 'none');
    assert.strictEqual(parseTaskSidebar(['/qskip 跳過任務剩餘5次']).status, 'unknown');
});

test('isSameTask 不看進度', () => {
    const before = parseTaskSidebar(ACTIVE_LINES);
    const after = parseTaskSidebar(ACTIVE_LINES.map((line) => line.replace('0 / 128', '64 / 128')));
    assert.strictEqual(after.progress, 64);
    assert.ok(isSameTask(before, after));
});

test('findTaskRule 忽略空白比對，陣列要全部包含，取第一個符合的', () => {
    const rules = [
        { match: ['銅製', '合成'], idle: true },
        { match: '合成物品時消耗銅製物品', skip: true }
    ];
    const info = parseTaskSidebar(ACTIVE_LINES);
    assert.strictEqual(findTaskRule(rules, info), rules[0]);
    assert.strictEqual(findTaskRule([rules[1]], info), rules[1]);
    assert.strictEqual(findTaskRule([{ match: ['銅製', '黑石'], skip: true }], info), null);
    assert.strictEqual(findTaskRule(TASKS, info).steps[0].cmd, '/warp MikeDaGiGi_4');
});

test('tasks.js 每條設定都有 match，且只用一種處理方式與已知的步驟', () => {
    const knownStepKeys = new Set(['cmd', 'wait', 'goto', 'face', 'farm', 'at', 'click', 'harvest', 'radius', 'mature', 'notOn']);
    const registry = require('prismarine-registry')('1.20.4');
    for (const rule of TASKS) {
        assert.ok(rule.match && rule.match.length > 0, `缺少 match：${JSON.stringify(rule)}`);
        const modes = ['skip', 'idle', 'steps'].filter((key) => rule[key]);
        assert.strictEqual(modes.length, 1, `處理方式要剛好一種：${JSON.stringify(rule)}`);
        for (const step of rule.steps || []) {
            for (const key of Object.keys(step)) {
                assert.ok(knownStepKeys.has(key), `看不懂的步驟欄位 ${key}：${JSON.stringify(step)}`);
            }
            if (step.farm) assert.ok(Array.isArray(step.at) && step.at.length === 3, `farm 缺少 at：${JSON.stringify(step)}`);
            if (step.harvest) {
                assert.ok(Array.isArray(step.harvest) && step.harvest.length > 0, `harvest 要是方塊名稱陣列：${JSON.stringify(step)}`);
                for (const name of [...step.harvest, ...(step.notOn || [])]) {
                    assert.ok(registry.blocksByName[name], `沒有這種方塊：${name}`);
                }
            }
        }
    }
});

test('F3 角度與 mineflayer 弧度互轉', () => {
    // F3 yaw 0 = 南：mineflayer yaw π；F3 pitch 30（往下）＝ mineflayer pitch 負值
    const look = fromMinecraftAngles(0, 30);
    assert.ok(Math.abs(look.yaw - Math.PI) < 1e-9);
    assert.ok(Math.abs(look.pitch + Math.PI / 6) < 1e-9);

    for (const [yaw, pitch] of [[0, 0], [90, 45], [-90, -20], [179.5, 10], [-135, 0]]) {
        const radians = fromMinecraftAngles(yaw, pitch);
        assert.deepStrictEqual(toMinecraftAngles(radians.yaw, radians.pitch), { yaw, pitch });
    }
    // mineflayer yaw 0 = 北 = F3 的 -180（±180 都是北）
    assert.strictEqual(Math.abs(toMinecraftAngles(0, 0).yaw), 180);
});
