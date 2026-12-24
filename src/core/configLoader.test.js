const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildConfig, deepMerge, applyDerived, applyBotAccounts, configProblems } = require('./configLoader');

const DEFAULTS = {
    MY_MASTER_ID: '',
    WARP_BASE_COMMAND: '',
    TASK_HOME_COMMAND: null,
    TOSS_WARP_COMMAND: null,
    MAKE: { STATION_SIGN: '合成區', STATION_COMMANDS: null },
    DAMAGE_RETREAT: { enabled: false, warp: null },
    BUILD: { MATERIAL_STATION: { warp: '', standY: 46 }, SITE_COMMANDS: [] },
    BOT_OPTIONS: { host: 'jp.mcfallout.net', username: '' }
};

function writeLocal(content) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-config-'));
    const file = path.join(dir, 'config.local.js');
    fs.writeFileSync(file, content);
    return file;
}

test('deepMerge：物件一層層合併、陣列整個換掉，不改到預設值', () => {
    const merged = deepMerge(DEFAULTS, { BUILD: { MATERIAL_STATION: { warp: '/warp A' }, SITE_COMMANDS: [{ cmd: '/homes B' }] } });
    assert.deepStrictEqual(merged.BUILD.MATERIAL_STATION, { warp: '/warp A', standY: 46 });
    assert.deepStrictEqual(merged.BUILD.SITE_COMMANDS, [{ cmd: '/homes B' }]);
    assert.strictEqual(merged.BOT_OPTIONS.host, 'jp.mcfallout.net');
    assert.strictEqual(DEFAULTS.BUILD.MATERIAL_STATION.warp, '');
});

test('applyDerived：沒另外寫的回家、丟雜物、撤退、合成區都跟著 WARP_BASE_COMMAND；有寫就照寫的', () => {
    const derived = applyDerived({ ...DEFAULTS, WARP_BASE_COMMAND: '/warp BASE' });
    assert.strictEqual(derived.TASK_HOME_COMMAND, '/warp BASE');
    assert.strictEqual(derived.TOSS_WARP_COMMAND, '/warp BASE');
    assert.strictEqual(derived.DAMAGE_RETREAT.warp, '/warp BASE');
    assert.deepStrictEqual(derived.MAKE.STATION_COMMANDS, [{ cmd: '/warp BASE', wait: 7 }]);
    const own = applyDerived({ ...DEFAULTS, WARP_BASE_COMMAND: '/warp BASE', TOSS_WARP_COMMAND: '/warp TRASH' });
    assert.strictEqual(own.TOSS_WARP_COMMAND, '/warp TRASH');
    assert.strictEqual(DEFAULTS.DAMAGE_RETREAT.warp, null); // 預設值沒被改到
});

test('applyBotAccounts：帳號都寫在 BOTS，第一個放進 BOT_OPTIONS.username；舊寫法照樣能用', () => {
    const bots = [{ id: 'main', username: 'BOT_A' }, { id: 'bot2', username: 'BOT_B', retreatOnDamage: true }];
    const now = applyBotAccounts({ ...DEFAULTS, BOTS: bots });
    assert.strictEqual(now.BOT_OPTIONS.username, 'BOT_A');
    assert.strictEqual(now.BOT_OPTIONS.host, 'jp.mcfallout.net');
    assert.deepStrictEqual(now.BOTS, bots);
    assert.strictEqual(DEFAULTS.BOT_OPTIONS.username, ''); // 預設值沒被改到

    const old = applyBotAccounts({ ...DEFAULTS, BOT_OPTIONS: { host: 'h', username: 'OLD' }, BOTS: [{ id: 'main' }, { id: 'bot2', username: 'BOT_B' }] });
    assert.strictEqual(old.BOT_OPTIONS.username, 'OLD');
    assert.strictEqual(old.BOTS[0].username, 'OLD');
    assert.strictEqual(old.BOTS[1].username, 'BOT_B');

    const both = applyBotAccounts({ ...DEFAULTS, BOT_OPTIONS: { username: 'OLD' }, BOTS: [{ id: 'main', username: 'NEW' }] });
    assert.strictEqual(both.BOT_OPTIONS.username, 'NEW'); // 兩邊都寫以 BOTS 為準

    assert.strictEqual(applyBotAccounts({ ...DEFAULTS, BOT_OPTIONS: { username: 'OLD' } }).BOT_OPTIONS.username, 'OLD'); // 沒寫 BOTS
});

test('configProblems：沒有 config.local.js、必填沒填、還是範本的字都會列出來', () => {
    assert.strictEqual(configProblems(DEFAULTS, false).length, 4);
    const template = { ...DEFAULTS, MY_MASTER_ID: '你的主帳號ID', WARP_BASE_COMMAND: '/warp 你的基地', BOT_OPTIONS: { username: 'BOT_A' } };
    const problems = configProblems(template, true);
    assert.strictEqual(problems.length, 2);
    assert.match(problems[0], /MY_MASTER_ID 還是範本/);
    assert.deepStrictEqual(configProblems({ ...template, MY_MASTER_ID: 'ME', WARP_BASE_COMMAND: '/warp X' }, true), []);
});

test('buildConfig：讀 MC_BOT_CONFIG_LOCAL 指定的檔；檔案不存在就用預設值並提醒', () => {
    const file = writeLocal("module.exports = { MY_MASTER_ID: 'ME', WARP_BASE_COMMAND: '/warp X', BOT_OPTIONS: { username: 'BOT_A' } };");
    const config = buildConfig(DEFAULTS, { MC_BOT_CONFIG_LOCAL: file });
    assert.strictEqual(config.LOCAL_CONFIG_FILE, file);
    assert.deepStrictEqual(config.CONFIG_PROBLEMS, []);
    assert.strictEqual(config.BOT_OPTIONS.host, 'jp.mcfallout.net');
    assert.strictEqual(config.TASK_HOME_COMMAND, '/warp X');

    const missing = buildConfig(DEFAULTS, { MC_BOT_CONFIG_LOCAL: path.join(path.dirname(file), 'nope.js') });
    assert.strictEqual(missing.LOCAL_CONFIG_FILE, null);
    assert.match(missing.CONFIG_PROBLEMS[0], /找不到 config\.local\.js/);
});

test('buildConfig：帳號只寫在 BOTS 就不會被說沒填，BOT_OPTIONS 也拿得到', () => {
    const file = writeLocal("module.exports = { MY_MASTER_ID: 'ME', WARP_BASE_COMMAND: '/warp X', BOTS: [{ id: 'main', username: 'BOT_A' }] };");
    const config = buildConfig(DEFAULTS, { MC_BOT_CONFIG_LOCAL: file });
    assert.deepStrictEqual(config.CONFIG_PROBLEMS, []);
    assert.strictEqual(config.BOT_OPTIONS.username, 'BOT_A');
    const empty = buildConfig(DEFAULTS, { MC_BOT_CONFIG_LOCAL: writeLocal("module.exports = { MY_MASTER_ID: 'ME', WARP_BASE_COMMAND: '/warp X' };") });
    assert.match(empty.CONFIG_PROBLEMS[0], /BOTS 第一個的 username/);
});

test('buildConfig：config.local.js 匯出的不是物件就報錯，不用一半的設定亂跑', () => {
    const file = writeLocal('module.exports = [];');
    assert.throws(() => buildConfig(DEFAULTS, { MC_BOT_CONFIG_LOCAL: file }), /要匯出一個物件/);
});
