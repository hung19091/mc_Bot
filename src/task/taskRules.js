// tasks.js 的讀取、格式檢查與熱更新：存檔後自動重新讀取，格式有錯就繼續用舊規則。
const fs = require('fs');
const path = require('path');
const { resolveBreedingAnimals, BREEDING_FOODS } = require('./breeding');

const TASKS_PATH = path.resolve(__dirname, '../../tasks.js');
const STEP_KEYS = new Set(['cmd', 'wait', 'goto', 'face', 'farm', 'at', 'click', 'harvest', 'radius', 'mature', 'notOn', 'bonemeal', 'attack', 'fish', 'breed', 'take', 'chest', 'sign', 'count', 'first', 'optional', 'skipIfHave', 'via', 'per', 'stay', 'fixed', 'maxDepth', 'craft', 'store', 'rtp', 'dig', 'path', 'rightClick', 'tool', 'whenFull', 'away', 'back', 'craftCycle', 'from', 'stacks', 'shard', 'station']);
const WATCH_DEBOUNCE_MS = 500; // 編輯器存檔常連發好幾個事件，等安靜下來再讀

let currentRules = [];
let registry = null;

function getRegistry() {
    if (!registry) {
        const { BOT_OPTIONS } = require('../../config');
        registry = require('prismarine-registry')(BOT_OPTIONS.version);
    }
    return registry;
}

// 這些步驟只是「在背景開始做」，一開始就算完成，馬上接著跑下一步
const BACKGROUND_STEPS = ['farm', 'harvest', 'dig', 'craft', 'craftCycle', 'bonemeal', 'attack', 'fish', 'breed', 'stay'];

/**
 * 格式正確但邏輯可能不對的寫法，只提醒、照樣套用。
 * 目前檢查：store 放在背景工作後面（會在剛開始做的時候就回基地，不是任務完成後）。
 * @param {object[]} rules 已通過 validateTaskRules 的規則
 * @returns {string[]}
 */
function findRuleWarnings(rules) {
    const warnings = [];
    rules.forEach((rule, index) => {
        const label = `第 ${index + 1} 條（${[].concat(rule.match).join(' + ')}）`;
        let background = null;
        (rule.steps || []).forEach((step, stepIndex) => {
            if (step.store && background) {
                warnings.push(`${label} 第 ${stepIndex + 1} 步 store 在 ${background} 後面：${background} 是背景工作，`
                    + `store 會在剛開始做時就回基地。任務完成（抽獎後）才存倉請在規則加 storeAfter: true`);
            }
            const found = BACKGROUND_STEPS.find((key) => step[key] !== undefined);
            if (found && !background) background = found;
        });
    });
    return warnings;
}

const isCoords = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

/**
 * 檢查規則格式，回傳錯誤訊息清單（空陣列代表沒問題）。
 * @param {unknown} rules tasks.js 匯出的內容
 * @param {object} [blockRegistry] 用來確認方塊名稱，預設依 config 的版本
 * @returns {string[]}
 */
function validateTaskRules(rules, blockRegistry = getRegistry()) {
    if (!Array.isArray(rules)) return ['tasks.js 要匯出一個陣列（module.exports = [ ... ]）'];

    const errors = [];
    rules.forEach((rule, index) => {
        const where = `第 ${index + 1} 條`;
        if (!rule || typeof rule !== 'object') {
            errors.push(`${where} 不是 { ... } 物件`);
            return;
        }
        const label = `${where}（${[].concat(rule.match ?? '沒有 match').join('+')}）`;
        if (!rule.match || rule.match.length === 0) errors.push(`${label} 缺少 match`);

        const modes = ['skip', 'idle', 'steps'].filter((key) => rule[key]);
        if (modes.length !== 1) errors.push(`${label} skip／idle／steps 要剛好寫一種`);
        if (rule.storeAfter !== undefined && typeof rule.storeAfter !== 'boolean') {
            errors.push(`${label} storeAfter 要寫 true 或 false`);
        }
        if (rule.steps && !Array.isArray(rule.steps)) {
            errors.push(`${label} steps 要是陣列`);
            return;
        }

        (rule.steps || []).forEach((step, stepIndex) => {
            const stepLabel = `${label} 第 ${stepIndex + 1} 步`;
            if (!step || typeof step !== 'object') {
                errors.push(`${stepLabel} 不是 { ... } 物件`);
                return;
            }
            for (const key of Object.keys(step)) {
                if (!STEP_KEYS.has(key)) errors.push(`${stepLabel} 看不懂的欄位 ${key}`);
            }
            if (step.goto !== undefined && !isCoords(step.goto)) errors.push(`${stepLabel} goto 要是 [x, y, z]`);
            if (step.stay !== undefined && !isCoords(step.stay)) errors.push(`${stepLabel} stay 要是 [x, y, z]`);
            if (step.face !== undefined && !(Array.isArray(step.face) && step.face.length === 2)) {
                errors.push(`${stepLabel} face 要是 [yaw, pitch]`);
            }
            if (step.wait !== undefined && !(Number(step.wait) >= 0)) errors.push(`${stepLabel} wait 要是秒數`);
            if (step.farm && !isCoords(step.at)) errors.push(`${stepLabel} farm 缺少 at: [x, y, z]`);
            if (step.harvest !== undefined) {
                if (!Array.isArray(step.harvest) || step.harvest.length === 0) {
                    errors.push(`${stepLabel} harvest 要是方塊名稱陣列`);
                } else {
                    for (const name of [...step.harvest, ...(step.notOn || [])]) {
                        if (!blockRegistry.blocksByName[name]) errors.push(`${stepLabel} 沒有這種方塊：${name}`);
                    }
                }
                if (step.fixed !== undefined && typeof step.fixed !== 'boolean') errors.push(`${stepLabel} fixed 要寫 true 或 false`);
                if (step.rightClick !== undefined && typeof step.rightClick !== 'boolean') errors.push(`${stepLabel} rightClick 要寫 true 或 false`);
                if (step.tool !== undefined && !blockRegistry.itemsByName[step.tool]) errors.push(`${stepLabel} 沒有這種工具：${step.tool}`);
                if (step.tool !== undefined && step.rightClick) errors.push(`${stepLabel} tool 不能跟 rightClick 一起寫（右鍵採果實不用工具）`);
            }
            if (step.dig !== undefined) {
                if (!Array.isArray(step.dig) || step.dig.length === 0) {
                    errors.push(`${stepLabel} dig 要是方塊名稱陣列，例如 ['end_stone']`);
                } else {
                    for (const name of step.dig) {
                        if (!blockRegistry.blocksByName[name]) errors.push(`${stepLabel} 沒有這種方塊：${name}`);
                    }
                }
                if (step.maxDepth !== undefined && !(Number.isInteger(step.maxDepth) && step.maxDepth >= 0)) {
                    errors.push(`${stepLabel} maxDepth 要是 0 以上的整數`);
                }
                if (step.rtp !== undefined && step.rtp !== true && !(typeof step.rtp === 'string' && step.rtp.startsWith('/'))) {
                    errors.push(`${stepLabel} rtp 要寫 true 或傳送指令，例如 '/rtp'`);
                }
            }
            // 收穫（harvest）和破壞方塊（dig）的設定分開：農田不會到處都有，收穫時不能 rtp
            // craft 可以單獨一步（原地等素材合成），也可以跟 dig 一起寫（邊挖邊合成）
            if (step.craft !== undefined && !blockRegistry.itemsByName[step.craft]) errors.push(`${stepLabel} 沒有這種物品：${step.craft}`);
            if (step.craft !== undefined && step.harvest !== undefined) errors.push(`${stepLabel} craft 不能跟 harvest 一起寫（要邊挖邊合成請用 dig）`);
            if (step.whenFull !== undefined && typeof step.whenFull !== 'boolean') errors.push(`${stepLabel} whenFull 要寫 true 或 false`);
            if (step.away !== undefined && !(typeof step.away === 'string' && step.away.startsWith('/'))) errors.push(`${stepLabel} away 要寫傳送指令，例如 '/back'`);
            if (step.back !== undefined && !(typeof step.back === 'string' && step.back.startsWith('/'))) errors.push(`${stepLabel} back 要寫傳送指令，例如 '/back'`);
            if (step.back !== undefined && step.away === undefined) errors.push(`${stepLabel} back 要跟 away 一起寫（away 是去、back 是回）`);
            for (const key of ['whenFull', 'away', 'back']) {
                if (step[key] !== undefined && (step.craft === undefined || step.dig !== undefined)) errors.push(`${stepLabel} ${key} 只能用在單獨的 craft（原地合成）`);
            }
            for (const key of ['maxDepth', 'rtp']) {
                if (step[key] !== undefined && step.dig === undefined) errors.push(`${stepLabel} ${key} 只能用在 dig（破壞方塊）`);
            }
            for (const key of ['mature', 'notOn', 'fixed', 'rightClick', 'tool']) {
                if (step[key] !== undefined && step.harvest === undefined) errors.push(`${stepLabel} ${key} 只能用在 harvest（收穫作物）`);
            }
            if (step.attack !== undefined) {
                if (!Array.isArray(step.attack) || step.attack.length === 0) {
                    errors.push(`${stepLabel} attack 要寫怪物名稱陣列，例如 ['pillager']`);
                } else {
                    for (const name of step.attack) {
                        if (!blockRegistry.entitiesByName[name]) errors.push(`${stepLabel} 沒有這種怪物：${name}`);
                    }
                }
            }
            if (step.bonemeal !== undefined && step.bonemeal !== true) {
                if (!Array.isArray(step.bonemeal) || step.bonemeal.length === 0) {
                    errors.push(`${stepLabel} bonemeal 要寫 true（所有樹苗）或方塊名稱陣列`);
                } else {
                    for (const name of step.bonemeal) {
                        if (!blockRegistry.blocksByName[name]) errors.push(`${stepLabel} 沒有這種方塊：${name}`);
                    }
                }
            }
            if (step.take !== undefined) {
                if (!Array.isArray(step.take) || step.take.length === 0) {
                    errors.push(`${stepLabel} take 要寫物品名稱陣列，例如 ['fishing_rod']`);
                } else {
                    for (const name of step.take) {
                        if (!blockRegistry.itemsByName[name]) errors.push(`${stepLabel} 沒有這種物品：${name}`);
                    }
                }
                if (step.chest !== undefined && !isCoords(step.chest)) errors.push(`${stepLabel} chest 要是 [x, y, z]`);
                for (const key of ['first', 'optional', 'skipIfHave']) {
                    if (step[key] !== undefined && typeof step[key] !== 'boolean') errors.push(`${stepLabel} ${key} 要寫 true 或 false`);
                }
                if (step.via !== undefined && !(typeof step.via === 'string' && step.via.startsWith('/'))) {
                    errors.push(`${stepLabel} via 要寫傳送指令，例如 '/warp 你的基地'`);
                }
                if (step.sign !== undefined && !(typeof step.sign === 'string' && step.sign.trim())) {
                    errors.push(`${stepLabel} sign 要寫告示牌上的關鍵字，例如 '釣竿飼料區'`);
                }
                if (step.count !== undefined && step.count !== 'task' && !(Number.isInteger(step.count) && step.count > 0)) {
                    errors.push(`${stepLabel} count 要是正整數，或寫 'task'（照任務還差多少來拿）`);
                }
                if (step.per !== undefined) {
                    if (step.count !== 'task') errors.push(`${stepLabel} per 要搭配 count: 'task'`);
                    if (!(typeof step.per === 'number' && step.per > 0)) errors.push(`${stepLabel} per 要是大於 0 的數字（任務每 1 個進度要用幾個）`);
                }
            }
            if (step.craftCycle !== undefined) {
                if (!blockRegistry.itemsByName[step.craftCycle]) errors.push(`${stepLabel} 沒有這種物品：${step.craftCycle}`);
                if (!blockRegistry.itemsByName[step.from]) errors.push(`${stepLabel} craftCycle 要寫 from（材料，例如 'redstone'）`);
                if (!(typeof step.sign === 'string' && step.sign.trim())) errors.push(`${stepLabel} craftCycle 要寫 sign（材料箱告示牌上的字，例如 '紅石'）`);
                if (step.stacks !== undefined && !(Number.isInteger(step.stacks) && step.stacks > 0 && step.stacks <= 30)) errors.push(`${stepLabel} stacks 要是 1～30 的整數（一次拿幾組材料）`);
                if (step.shard !== undefined && !(Number.isInteger(step.shard) && step.shard > 0)) errors.push(`${stepLabel} shard 要是分流號碼，例如 37`);
                if (step.station !== undefined && !(typeof step.station === 'string' && step.station.startsWith('/'))) errors.push(`${stepLabel} station 要寫傳送指令，例如 '/homes craft'`);
            }
            for (const key of ['from', 'stacks', 'shard', 'station']) {
                if (step[key] !== undefined && step.craftCycle === undefined) errors.push(`${stepLabel} ${key} 只能用在 craftCycle（合成循環）`);
            }
            if (step.store !== undefined && step.store !== true) errors.push(`${stepLabel} store 要寫 true`);
            if (step.fish !== undefined && step.fish !== true) errors.push(`${stepLabel} fish 要寫 true`);
            if (step.path !== undefined) {
                if (step.breed === undefined) errors.push(`${stepLabel} path 只能用在 breed（繁殖巡邏）`);
                if (!(Array.isArray(step.path) && step.path.length >= 2 && step.path.every(isCoords))) {
                    errors.push(`${stepLabel} path 要寫至少兩個座標，例如 [[x, y, z], [x, y, z]]`);
                }
            }
            if (step.breed !== undefined && !resolveBreedingAnimals(step.breed)) {
                errors.push(`${stepLabel} breed 要寫 true（任何動物）或動物名稱陣列，可用：${Object.keys(BREEDING_FOODS).join('、')}`);
            }
        });
    });
    return errors;
}

/**
 * 重新讀取 tasks.js（不用重開 BOT）並檢查格式。不會更動目前使用中的規則。
 * @param {string} [filePath]
 * @returns {{rules: object[]|null, errors: string[]}}
 */
function loadTaskRules(filePath = TASKS_PATH) {
    const resolved = require.resolve(filePath);
    delete require.cache[resolved];
    let rules;
    try {
        rules = require(resolved);
    } catch (err) {
        delete require.cache[resolved];
        // 語法錯誤的行號只在 stack 第一行，例如 "G:\...\tasks.js:88"
        const line = String(err.stack || '').match(/\.js:(\d+)/);
        return { rules: null, errors: [`語法錯誤${line ? `（第 ${line[1]} 行附近）` : ''}：${err.message}`] };
    }
    const errors = validateTaskRules(rules);
    if (errors.length > 0) return { rules: null, errors, warnings: [] };
    return { rules, errors, warnings: findRuleWarnings(rules) };
}

/**
 * 讀取並套用 tasks.js。有錯時保留舊規則。
 * @returns {{ok: boolean, count: number, errors: string[], warnings: string[]}} warnings：格式正確但邏輯可能有問題（照樣套用）
 */
function reloadTaskRules(filePath = TASKS_PATH) {
    const { rules, errors, warnings = [] } = loadTaskRules(filePath);
    if (rules) currentRules = rules;
    return { ok: Boolean(rules), count: currentRules.length, errors, warnings };
}

/** 目前使用中的規則。 */
function getTaskRules() {
    return currentRules;
}

/** 組出要給主人看的一行說明（私訊有長度限制，錯誤最多列 3 條）。 */
function describeReload({ ok, count, errors, warnings = [] }) {
    if (ok && warnings.length > 0) {
        return `⚠️ 任務規則已更新（共 ${count} 條），但有 ${warnings.length} 個寫法可能有問題：${warnings[0].slice(0, 120)}`;
    }
    if (ok) return `✅ 任務規則已更新（共 ${count} 條）。`;
    const shown = errors.slice(0, 3).map((text) => text.slice(0, 80)).join('；');
    const more = errors.length > 3 ? `…等 ${errors.length} 個問題` : '';
    return `❌ tasks.js 有錯，繼續用舊規則（${count} 條）：${shown}${more}`;
}

let watcher = null;

/**
 * 監看 tasks.js，存檔後自動重新讀取。監看資料夾而不是檔案本身：
 * 有些編輯器存檔是「寫新檔再改名」，直接監看檔案會在第一次存檔後失效。
 * @param {(result: {ok: boolean, count: number, errors: string[]}) => void} onReload
 * @param {string} [filePath]
 */
function watchTaskRules(onReload, filePath = TASKS_PATH) {
    if (watcher) return;
    const fileName = path.basename(filePath);
    let timer = null;
    let lastContent = fs.readFileSync(filePath, 'utf8');

    watcher = fs.watch(path.dirname(filePath), (eventType, changed) => {
        if (changed !== fileName) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
            let content;
            try {
                content = fs.readFileSync(filePath, 'utf8');
            } catch (err) {
                return; // 改名存檔的中間狀態，檔案暫時不存在
            }
            if (content === lastContent) return; // 只是存檔沒改內容
            lastContent = content;
            onReload(reloadTaskRules(filePath));
        }, WATCH_DEBOUNCE_MS);
    });
    watcher.on('error', (err) => console.error('❌ [任務規則] 無法監看 tasks.js：', err.message));
}

function unwatchTaskRules() {
    if (watcher) watcher.close();
    watcher = null;
}

const PENDING_MARKER = '// ===== 待新增 =====';

/**
 * 在 tasks.js 的「待新增」區加一條 skip 規則並重新讀取。檔案本身改完會被 watchTaskRules 再讀一次，沒關係。
 * 寫完讀不進來（理論上不會）就把檔案還原。
 * @param {string} matchText 要跳過的任務文字
 * @param {string} [filePath]
 * @returns {{ok: boolean, reason?: string}}
 */
function addPendingSkipRule(matchText, filePath = TASKS_PATH) {
    const text = String(matchText).trim();
    if (!text) return { ok: false, reason: '任務文字是空的' };
    const original = fs.readFileSync(filePath, 'utf8');
    const literal = `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    if (original.includes(`match: ${literal}`)) return { ok: false, reason: 'tasks.js 已經有這條規則' };

    const eol = original.includes('\r\n') ? '\r\n' : '\n';
    const line = `    { match: ${literal}, skip: true }, // 自動加入：${new Date().toLocaleString('zh-TW', { hour12: false })}`;
    let updated;
    const markerAt = original.indexOf(PENDING_MARKER);
    if (markerAt >= 0) {
        const lineEnd = original.indexOf('\n', markerAt);
        updated = `${original.slice(0, lineEnd + 1)}${line}${eol}${original.slice(lineEnd + 1)}`;
    } else {
        const closeAt = original.lastIndexOf('];');
        if (closeAt < 0) return { ok: false, reason: '找不到 tasks.js 的結尾 ];' };
        // 沒有待新增區：在陣列最後補一個（前一條規則後面要有逗號）
        const before = original.slice(0, closeAt).replace(/\s*$/, '');
        const comma = before.endsWith(',') || before.endsWith('[') ? '' : ',';
        updated = `${before}${comma}${eol}${eol}    ${PENDING_MARKER}${eol}${line}${eol}${original.slice(closeAt)}`;
    }

    fs.writeFileSync(filePath, updated, 'utf8');
    const result = reloadTaskRules(filePath);
    if (!result.ok) {
        fs.writeFileSync(filePath, original, 'utf8');
        reloadTaskRules(filePath);
        return { ok: false, reason: `寫入後格式有誤，已還原：${result.errors[0] ?? ''}` };
    }
    return { ok: true };
}

module.exports = {
    findRuleWarnings,
    TASKS_PATH,
    addPendingSkipRule,
    validateTaskRules,
    loadTaskRules,
    reloadTaskRules,
    getTaskRules,
    describeReload,
    watchTaskRules,
    unwatchTaskRules
};
