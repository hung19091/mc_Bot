const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TASKS = require('../../tasks');
const { validateTaskRules, loadTaskRules, reloadTaskRules, getTaskRules, describeReload, addPendingSkipRule, findRuleWarnings } = require('./taskRules');

test('目前的 tasks.js 格式正確', () => {
    assert.deepStrictEqual(validateTaskRules(TASKS), []);
});

test('格式檢查抓得到常見錯誤', () => {
    const errors = validateTaskRules([
        { skip: true },
        { match: 'A', skip: true, idle: true },
        { match: 'B', steps: [{ goto: [1, 2] }, { farm: 'potato' }, { harvest: ['chorus_plantt'] }, { walk: 1 }] },
        { match: 'C', storeAfter: 'yes', steps: [{ bonemeal: 'all' }, { bonemeal: ['oak_saplin'] }] }
    ]);
    const text = errors.join('\n');
    assert.match(text, /第 1 條.*缺少 match/);
    assert.match(text, /第 2 條.*剛好寫一種/);
    assert.match(text, /第 1 步 goto 要是 \[x, y, z\]/);
    assert.match(text, /第 2 步 farm 缺少 at/);
    assert.match(text, /沒有這種方塊：chorus_plantt/);
    assert.match(text, /看不懂的欄位 walk/);
    assert.match(text, /第 4 條.*storeAfter 要寫 true 或 false/);
    assert.match(text, /第 1 步 bonemeal 要寫 true/);
    assert.match(text, /沒有這種方塊：oak_saplin/);
    assert.deepStrictEqual(validateTaskRules([{ match: 'D', storeAfter: true, steps: [{ bonemeal: true }, { bonemeal: ['oak_sapling'] }] }]), []);
    assert.deepStrictEqual(validateTaskRules([{ match: 'E', steps: [{ attack: ['pillager'], radius: 3 }] }]), []);
    const attackErrors = validateTaskRules([{ match: 'F', steps: [{ attack: true }, { attack: ['pilager'] }] }]).join('\n');
    assert.match(attackErrors, /attack 要寫怪物名稱陣列/);
    assert.match(attackErrors, /沒有這種怪物：pilager/);
    assert.deepStrictEqual(validateTaskRules([{ match: 'G', steps: [{ fish: true }, { breed: true }, { breed: ['cow'], radius: 4 }] }]), []);
    const animalErrors = validateTaskRules([{ match: 'H', steps: [{ fish: 'yes' }, { breed: ['wolf'] }] }]).join('\n');
    assert.match(animalErrors, /fish 要寫 true/);
    assert.match(animalErrors, /breed 要寫 true/);
    assert.deepStrictEqual(validateTaskRules([{ match: 'I', steps: [{ store: true }, { harvest: ['potatoes'], fixed: true }, { dig: ['end_stone'], maxDepth: 1, craft: 'end_stone_bricks', rtp: true }, { craft: 'polished_basalt' }, { take: ['wheat'] }, { take: ['fishing_rod'], chest: [1, 2, 3], count: 3 }, { take: ['carrot'], sign: '飼料區' }, { take: ['iron_sword'], via: '/warp A', skipIfHave: true }, { stay: [1, 2, 3], face: [90, 10] }, { breed: ['sheep'], path: [[0, 64, 0], [0, 64, 16]] }] }]), []);
    const takeErrors = validateTaskRules([{ match: 'J', steps: [{ take: 'wheat' }, { take: ['wheet'], chest: [1, 2], count: 0, sign: '' }, { take: ['iron_sword'], via: 'warp A' }, { stay: [1, 2] }] }]).join('\n');
    assert.match(takeErrors, /take 要寫物品名稱陣列/);
    assert.match(takeErrors, /沒有這種物品：wheet/);
    assert.match(takeErrors, /chest 要是 \[x, y, z\]/);
    assert.match(takeErrors, /count 要是正整數/);
    assert.match(takeErrors, /sign 要寫告示牌上的關鍵字/);
    assert.match(takeErrors, /via 要寫傳送指令/);
    assert.match(takeErrors, /stay 要是 \[x, y, z\]/);
    assert.deepStrictEqual(validateTaskRules({}), ['tasks.js 要匯出一個陣列（module.exports = [ ... ]）']);
});

test('重新讀取：有錯時保留舊規則，修好後換成新規則', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-tasks-'));
    const file = path.join(dir, 'tasks.js');
    try {
        fs.writeFileSync(file, "module.exports = [{ match: 'A', skip: true }];");
        assert.deepStrictEqual(reloadTaskRules(file), { ok: true, count: 1, errors: [], warnings: [] });

        fs.writeFileSync(file, "module.exports = [\n{ match: 'A', skip: true }\n{ match: 'B', idle: true }];");
        const broken = reloadTaskRules(file);
        assert.strictEqual(broken.ok, false);
        assert.match(broken.errors[0], /語法錯誤（第 \d+ 行附近）/);
        assert.strictEqual(getTaskRules()[0].match, 'A');
        assert.match(describeReload(broken), /繼續用舊規則（1 條）/);

        fs.writeFileSync(file, "module.exports = [{ match: 'A', skip: true }, { match: 'B', idle: true }];");
        assert.strictEqual(loadTaskRules(file).rules.length, 2);
        assert.strictEqual(reloadTaskRules(file).count, 2);
        assert.strictEqual(describeReload({ ok: true, count: 2, errors: [] }), '✅ 任務規則已更新（共 2 條）。');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('自動跳過：把新任務寫進待新增區，重複的不寫；沒有待新增區就補在最後', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-tasks-'));
    const file = path.join(dir, 'tasks.js');
    try {
        fs.writeFileSync(file, "module.exports = [\r\n    { match: 'A', idle: true },\r\n\r\n    // ===== 待新增 =====\r\n    { match: 'B', skip: true },\r\n\r\n    { match: 'C', skip: true }\r\n];\r\n");
        assert.deepStrictEqual(addPendingSkipRule("擊殺 It's 怪", file), { ok: true });
        const content = fs.readFileSync(file, 'utf8');
        assert.match(content, /待新增 =====\r\n    \{ match: '擊殺 It\\'s 怪', skip: true \}, \/\/ 自動加入/);
        assert.ok(getTaskRules().some((rule) => rule.match === "擊殺 It's 怪" && rule.skip));
        assert.strictEqual(addPendingSkipRule("擊殺 It's 怪", file).ok, false);

        fs.writeFileSync(file, "module.exports = [\n    { match: 'A', idle: true }\n];\n");
        assert.deepStrictEqual(addPendingSkipRule('新任務', file), { ok: true });
        assert.deepStrictEqual(getTaskRules().map((rule) => rule.match), ['A', '新任務']);
        assert.match(fs.readFileSync(file, 'utf8'), /\/\/ ===== 待新增 =====/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        reloadTaskRules();
    }
});

test('validateTaskRules：收穫（harvest）和破壞方塊（dig）的設定不能混用', () => {
    const errors = validateTaskRules([{ match: 'X', steps: [
        { harvest: ['potatoes'], rtp: true },
        { dig: ['end_stone'], mature: true }
    ] }]);
    assert.ok(errors.some((text) => text.includes('第 1 步 rtp 只能用在 dig')));
    assert.ok(errors.some((text) => text.includes('第 2 步 mature 只能用在 harvest')));
});

test('findRuleWarnings：store 放在背景工作後面會警告，放最前面不會', () => {
    const warnings = findRuleWarnings([
        { match: 'A', steps: [{ store: true }, { cmd: '/warp X' }, { dig: ['end_stone'] }] },
        { match: 'B', steps: [{ cmd: '/warp X' }, { dig: ['end_stone'] }, { store: true }] }
    ]);
    assert.strictEqual(warnings.length, 1);
    assert.ok(warnings[0].includes('第 2 條（B） 第 3 步 store 在 dig 後面'));
    assert.ok(warnings[0].includes('storeAfter: true'));
    assert.ok(describeReload({ ok: true, count: 2, errors: [], warnings }).startsWith('⚠️ 任務規則已更新'));
    assert.deepStrictEqual(findRuleWarnings(TASKS), []); // 目前的 tasks.js 沒有這種寫法
});

test('validateTaskRules：harvest 的 tool 要是物品、不能配 rightClick、只能用在 harvest', () => {
    assert.deepStrictEqual(validateTaskRules([{ match: 'A', steps: [{ harvest: ['vine'], tool: 'shears' }] }]), []);
    const text = validateTaskRules([{ match: 'B', steps: [
        { harvest: ['vine'], tool: 'sheers' },
        { harvest: ['sweet_berry_bush'], rightClick: true, tool: 'shears' },
        { dig: ['vine'], tool: 'shears' }
    ] }]).join('\n');
    assert.match(text, /沒有這種工具：sheers/);
    assert.match(text, /tool 不能跟 rightClick 一起寫/);
    assert.match(text, /tool 只能用在 harvest/);
});

test('validateTaskRules：原地合成的 whenFull、away', () => {
    assert.deepStrictEqual(validateTaskRules([{ match: 'A', steps: [{ craft: 'furnace', whenFull: true, away: '/back' }] }]), []);
    const text = validateTaskRules([{ match: 'B', steps: [
        { craft: 'furnace', whenFull: 'yes', away: 'back' },
        { dig: ['stone'], craft: 'furnace', whenFull: true },
        { harvest: ['wheat'], away: '/back' }
    ] }]).join('\n');
    assert.match(text, /whenFull 要寫 true 或 false/);
    assert.match(text, /away 要寫傳送指令/);
    assert.match(text, /第 2 步 whenFull 只能用在單獨的 craft/);
    assert.match(text, /第 3 步 away 只能用在單獨的 craft/);
});

test('validateTaskRules：原地合成的 back（回來用的指令）要跟 away 一起寫', () => {
    assert.deepStrictEqual(validateTaskRules([{ match: 'A', steps: [{ craft: 'furnace', whenFull: true, away: '/warp HIRO_QQX_2', back: '/back' }] }]), []);
    const text = validateTaskRules([{ match: 'A', steps: [
        { craft: 'furnace', back: '/back' },
        { craft: 'furnace', away: '/back', back: 'back' }
    ] }]).join('\n');
    assert.match(text, /第 1 步 back 要跟 away 一起寫/);
    assert.match(text, /第 2 步 back 要寫傳送指令/);
});
