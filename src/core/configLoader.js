// 設定分兩層：config.js 是大家共用的預設值（進 git），config.local.js 是每個人自己的值（不進 git）。
// 啟動時先拿預設值，再用 config.local.js 有寫的欄位蓋過去；物件會一層層合併，陣列和其他值整個換掉。
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
/** config.local.example.js 裡要換掉的字（還留著代表沒改）。 */
const PLACEHOLDER = '你的';

/** 一般的 { } 物件（不是陣列、null）才往下一層合併。 */
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 把 override 蓋到 base 上，回傳新物件（不改到 base）。
 * @param {object} base 預設值
 * @param {object} override 自己的設定
 */
function deepMerge(base, override) {
    const result = { ...base };
    for (const [key, value] of Object.entries(override || {})) {
        if (value === undefined) continue;
        result[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
    }
    return result;
}

/** 自己的設定檔放哪：環境變數 MC_BOT_CONFIG_LOCAL（測試用）優先，不然是根目錄的 config.local.js。 */
function localConfigPath(env = process.env) {
    return env.MC_BOT_CONFIG_LOCAL ? path.resolve(env.MC_BOT_CONFIG_LOCAL) : path.join(ROOT, 'config.local.js');
}

/**
 * 讀自己的設定檔。檔案不存在回傳 null（還沒設定）；寫錯會直接丟出錯誤，免得用一半的設定亂跑。
 * @param {string} file
 */
function loadLocalConfig(file) {
    if (!fs.existsSync(file)) return null;
    const local = require(file);
    if (!isPlainObject(local)) throw new Error(`${path.basename(file)} 要匯出一個物件（module.exports = { ... }）`);
    return local;
}

/** 沒另外寫就跟著「回基地的指令」走的設定（只寫 WARP_BASE_COMMAND 就全部一起換）。 */
function applyDerived(config) {
    const base = config.WARP_BASE_COMMAND;
    const result = { ...config, MAKE: { ...config.MAKE }, DAMAGE_RETREAT: { ...config.DAMAGE_RETREAT } };
    if (!result.TASK_HOME_COMMAND) result.TASK_HOME_COMMAND = base;
    if (!result.TOSS_WARP_COMMAND) result.TOSS_WARP_COMMAND = base;
    if (!result.DAMAGE_RETREAT.warp) result.DAMAGE_RETREAT.warp = base;
    if (!result.MAKE.STATION_COMMANDS) result.MAKE.STATION_COMMANDS = base ? [{ cmd: base, wait: 7 }] : [];
    return result;
}

/**
 * BOT 帳號統一寫在 BOTS：第一個 BOT 的帳號同時放進 BOT_OPTIONS.username（BOT 程式登入用）。
 * 舊寫法（第一個帳號寫在 BOT_OPTIONS.username、BOTS 第一個沒寫 username）照樣能用；兩邊都寫以 BOTS 為準。
 * @param {object} config
 */
function applyBotAccounts(config) {
    const options = { ...config.BOT_OPTIONS };
    const bots = Array.isArray(config.BOTS) ? config.BOTS.map((entry) => (entry && typeof entry === 'object' ? { ...entry } : entry)) : config.BOTS;
    const first = Array.isArray(bots) && bots[0] && typeof bots[0] === 'object' ? bots[0] : null;
    const username = (first && first.username) || options.username || '';
    if (first && username) first.username = username;
    options.username = username;
    return { ...config, BOT_OPTIONS: options, BOTS: bots };
}

/**
 * 還沒設定好的地方（啟動時印出來提醒）。
 * @param {object} config 合併後的設定
 * @param {boolean} hasLocal 有沒有讀到 config.local.js
 */
function configProblems(config, hasLocal) {
    const problems = [];
    if (!hasLocal) problems.push('找不到 config.local.js：複製 config.local.example.js 改名成 config.local.js，再照裡面的說明填自己的資料');
    const required = [
        ['MY_MASTER_ID', '主人的遊戲 ID', config.MY_MASTER_ID],
        ['BOTS 第一個的 username', 'BOT 的遊戲帳號', config.BOT_OPTIONS && config.BOT_OPTIONS.username],
        ['WARP_BASE_COMMAND', '回基地的指令，例如 /warp 某處', config.WARP_BASE_COMMAND]
    ];
    for (const [key, what, value] of required) {
        if (!value) problems.push(`${key}（${what}）還沒填`);
        else if (String(value).includes(PLACEHOLDER)) problems.push(`${key} 還是範本的「${value}」，請換成自己的（${what}）`);
    }
    return problems;
}

/**
 * 組出最後的設定：預設值 → 蓋上 config.local.js → 補上跟著基地走的值。
 * 另外附上 LOCAL_CONFIG_FILE（讀到哪個檔，沒有是 null）、DEFAULTS（config.js 的預設值）和 CONFIG_PROBLEMS（還沒設定好的地方）。
 * @param {object} defaults config.js 裡的預設值
 * @param {NodeJS.ProcessEnv} [env]
 */
function buildConfig(defaults, env = process.env) {
    const file = localConfigPath(env);
    const local = loadLocalConfig(file);
    const config = applyBotAccounts(applyDerived(deepMerge(defaults, local || {})));
    Object.defineProperty(config, 'LOCAL_CONFIG_FILE', { value: local ? file : null, enumerable: false });
    Object.defineProperty(config, 'DEFAULTS', { value: defaults, enumerable: false }); // 控制台設定畫面要分得出哪些是自己寫的
    Object.defineProperty(config, 'CONFIG_PROBLEMS', { value: configProblems(config, Boolean(local)), enumerable: false });
    return config;
}

module.exports = { buildConfig, deepMerge, applyDerived, applyBotAccounts, configProblems, loadLocalConfig, localConfigPath };
