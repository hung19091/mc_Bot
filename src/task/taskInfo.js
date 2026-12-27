// 解析側邊欄的任務資訊，並依 tasks.js 找出對應設定。純函式，方便測試。
//
// 側邊欄範例（已去掉顏色碼）：
//   ▲ 你位於 分流37-主世界
//   綠寶石 ＄1,118,058元
//   ▲ 任務 【銅製工藝】 IV           ← 沒任務時是「尚無任務 可接取」
//   目標: 合成物品時消耗 銅製物品 0 / 128   ← 沒任務時是「蹲下+左鍵 接取新任務」
//   獎勵: ＄6,222元
//   期限: 1:53:25 下個任務 08:26
//   /qskip 跳過任務剩餘5次
// 今天做滿了：任務行還是「尚無任務 可接取」，目標變成「已達每日任務上限 : 120」

// 行首的 ▲ 之類符號；保留「/」才不會把「/qskip 跳過任務…」誤認成任務行
const LINE_PREFIX_PATTERN = /^[^\p{L}\p{N}/]+/u;

function toNumber(text) {
    return Number(String(text).replace(/,/g, ''));
}

/**
 * @typedef {object} TaskInfo
 * @property {'unknown'|'loading'|'available'|'none'|'cooldown'|'limit'|'active'} status
 *   unknown：側邊欄沒有任務行；available：可以接任務；none：沒任務也不能接；
 *   cooldown：「任務 冷卻中... 00:58」，倒數完才能接下一個；
 *   limit：「目標: 已達每日任務上限 : 120」，今天不能再接；active：進行中
 * @property {string} taskName   例如「【銅製工藝】 IV」
 * @property {string} target     目標整行，例如「合成物品時消耗 銅製物品 0 / 128」
 * @property {string} targetName 去掉進度的目標，例如「合成物品時消耗 銅製物品」
 * @property {number|null} progress
 * @property {number|null} total
 * @property {number|null} reward   任務本金
 * @property {number|null} emeralds 目前綠寶石餘額
 * @property {number|null} cooldownMs 冷卻剩下的毫秒數（只有 cooldown 時才有）
 * @property {number|null} dailyLimit 每日任務上限（只有 limit 時才有，例如 120）
 * @property {string|null} bonus 獎勵加成的時段，例如「獎勵: ＄19,200元 鑽石時段加成中」→ '鑽石'；沒有加成是 null
 */

/** 「00:58」「1:02:03」→ 毫秒；讀不到回傳 null。 */
function parseClock(text) {
    const match = /(\d+(?::\d{1,2}){1,2})/.exec(text);
    if (!match) return null;
    return match[1].split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/**
 * @param {string[]} lines 側邊欄由上到下的每行文字
 * @returns {TaskInfo}
 */
function parseTaskSidebar(lines) {
    const info = {
        status: 'unknown',
        taskName: '',
        target: '',
        targetName: '',
        progress: null,
        total: null,
        reward: null,
        emeralds: null,
        cooldownMs: null,
        dailyLimit: null,
        bonus: null
    };
    let hasTaskLine = false;

    for (const rawLine of lines) {
        const text = String(rawLine).replace(LINE_PREFIX_PATTERN, '').trim();
        let match;
        if ((match = /^任務\s*(.*)$/.exec(text))) {
            info.taskName = match[1].trim();
            hasTaskLine = true;
        } else if ((match = /^目標\s*[:：]\s*(.*)$/.exec(text))) {
            info.target = match[1].trim();
        } else if ((match = /^獎勵\s*[:：]\s*[＄$]?\s*([\d,]+)/.exec(text))) {
            info.reward = toNumber(match[1]);
            const bonus = /(\S+?)時段加成/.exec(text);
            if (bonus) info.bonus = bonus[1];
        } else if ((match = /^綠寶石\s*[＄$]?\s*([\d,]+)/.exec(text))) {
            info.emeralds = toNumber(match[1]);
        }
    }

    const progressMatch = /^(.*?)\s*([\d,]+)\s*\/\s*([\d,]+)$/.exec(info.target);
    if (progressMatch) {
        info.targetName = progressMatch[1].trim();
        info.progress = toNumber(progressMatch[2]);
        info.total = toNumber(progressMatch[3]);
    } else {
        info.targetName = info.target;
    }

    if (!hasTaskLine) {
        info.status = 'unknown';
    } else if (info.taskName.includes('讀取中')) {
        // 剛登入、換分流時側邊欄會先顯示「任務 讀取中...」，不是任務，等它讀完
        info.status = 'loading';
    } else if (info.taskName.includes('冷卻中')) {
        info.status = 'cooldown';
        info.cooldownMs = parseClock(info.taskName);
    } else if (/已達每日任務上限/.test(info.target)) {
        // 任務行照樣寫「可接取」，要先看目標，不然會一直蹲下點地板接不到
        info.status = 'limit';
        const limit = /上限\s*[:：]?\s*([\d,]+)/.exec(info.target);
        info.dailyLimit = limit ? toNumber(limit[1]) : null;
    } else if (info.taskName.includes('尚無任務')) {
        const canAccept = /可接取|接取新任務/.test(`${info.taskName} ${info.target}`);
        info.status = canAccept ? 'available' : 'none';
    } else {
        info.status = 'active';
    }
    return info;
}

/** 同一個任務：任務名稱和目標（不含進度）都相同。 */
function isSameTask(a, b) {
    return Boolean(a && b) && a.taskName === b.taskName && a.targetName === b.targetName;
}

/** 給人看的任務描述。 */
function describeTask(info) {
    return `${info.taskName}／${info.target}`;
}

const removeSpaces = (text) => String(text).replace(/\s+/g, '');

/**
 * 由上往下找第一個符合的設定；match 比對「任務名稱＋目標」，忽略空白。
 * @param {object[]} rules tasks.js 的內容
 * @param {TaskInfo} info
 * @returns {object|null}
 */
function findTaskRule(rules, info) {
    const haystack = removeSpaces(`${info.taskName}${info.targetName}`);
    return rules.find((rule) => {
        const keywords = Array.isArray(rule.match) ? rule.match : [rule.match];
        return keywords.length > 0 && keywords.every((keyword) => haystack.includes(removeSpaces(keyword)));
    }) || null;
}

module.exports = { parseTaskSidebar, isSameTask, describeTask, findTaskRule };
