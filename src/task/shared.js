// 任務模式各檔案共用的設定與小工具。
const config = require('../../config');
const { readSidebar } = require('../core/scoreboard');
const { parseTaskSidebar } = require('./taskInfo');
const { waitForCondition, notifyMaster } = require('../core/utils');

const TASK_CONFIG = {
    pollMs: 5000,
    cooldownExtraMs: 2000,         // 任務冷卻倒數結束後多等一下，側邊欄更新比較慢
    cooldownMaxWaitMs: 10 * 60 * 1000, // 一次最多睡這麼久（倒數讀錯也不會睡太久）
    acceptAttempts: 3,
    acceptVerifyMs: 6000,          // 點地板後等側邊欄出現任務的時間
    acceptRetryCooldownMs: 60000,  // 連續接不到時，隔多久再試
    acceptRelocate: true,          // 點了接不到：先換到旁邊普通地板再點，再不行回基地再點，都不行才等 acceptRetryCooldownMs
    acceptMoveRange: 3,            // 換地板時往旁邊找幾格內
    acceptHomeTiming: {},          // 接不到回基地時的傳送等待（測試用，覆蓋 home.js 的 HOME_CONFIG）
    stepFailCooldownMs: 60000,     // 步驟失敗（例如走不到）後，隔多久重來
    stuckMs: 20 * 60 * 1000,       // 同一個任務進度這麼久都沒動，就當成卡住：跳過任務並私訊主人
    stuckCheckMs: 30000,           // 多久檢查一次有沒有卡住
    skipCooldownMs: 20000,
    skipExhaustedRetryMs: 10 * 60 * 1000, // 伺服器說跳過次數用完，隔這麼久再試 /qskip
    unknownAutoSkipMs: 20 * 60 * 1000,    // 沒設定的任務等這麼久還沒加規則，就自動寫進 tasks.js 待新增區並跳過
    gotoTimeoutMs: 60000,
    gotoMaxDistance: 100,          // goto 只用來在傳送點附近走位，超過這個距離視為傳送失敗
    gotoThinkTimeoutMs: 15000,     // pathfinder 預設 5 秒算不出路線就放棄，地獄地形複雜，放寬一點
    pathStuckMs: 6000,             // 照路線走時這麼久移動不到 pathStuckDistance 格，就算卡住，改用別的辦法
    pathStuckDistance: 0.5,
    pathStuckClimb: 1.5,           // 垂直移動要超過這麼多才算有進展（爬梯子）；水裡上下浮動不算
    straightWalkMaxDistance: 4,    // 照路線走卡住時，離目標這麼近就改用直走（被擋會跳）
    directWalkTimeoutMs: 15000,
    directWalkStuckMs: 2000,       // 直走時這麼久沒有更接近目標，就判定被牆擋住
    stepBackMaxDistance: 3,        // 定點工作（例如骨粉）被擠開這個距離內，直接踏回去
    nearRange: 2,                  // 到不了目標那一格時，先用尋路繞到這個距離內，再直走最後一段
    progressPollMs: 2000,
    windowWaitMs: 5000,            // click 步驟等視窗出現的時間
    // 任務完成後等獎金與抽獎加碼入帳：至少等 minMs；餘額與抽獎訊息安靜 quietMs 才算發完；最多等 maxMs
    payout: { minMs: 10000, quietMs: 20000, maxMs: 180000 },
    homeWaitMs: config.TELEPORT_WAIT_MS
};

/** 等待指定時間，任務模式停止時立刻結束。 */
function pause(ms, isActive) {
    return waitForCondition(() => !isActive(), ms, () => false, 200);
}

/** 讀側邊欄並解析成任務資訊；沒有側邊欄時回傳 null。 */
function readTask(bot) {
    const sidebar = readSidebar(bot);
    return sidebar ? parseTaskSidebar(sidebar.lines.map((line) => line.text)) : null;
}

const DIMENSION_NAMES = { overworld: '主世界', the_nether: '地獄', the_end: '終界' };

/** 維度的中文名（minecraft:the_nether → 地獄）；讀不到回傳空字串。 */
function dimensionName(bot) {
    const raw = bot && bot.game && bot.game.dimension;
    if (!raw) return '';
    const key = String(raw).replace(/^minecraft:/, '');
    return DIMENSION_NAMES[key] || key;
}

/** 位置文字：(x, y, z)，讀得到維度就加在前面，例如「地獄 (-2865, 5, -2280)」（座標看不出在哪個維度）。 */
function positionText(bot) {
    const { x, y, z } = bot.entity.position;
    const dimension = dimensionName(bot);
    return `${dimension ? `${dimension} ` : ''}(${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)})`;
}

/**
 * 同一件事只私訊主人一次，避免每 5 秒洗版。事情解決後用 clear 讓下次能再提醒。
 * @param {import('mineflayer').Bot} bot
 */
function createNotices(bot) {
    const sent = new Set();
    return {
        once(key, text) {
            if (sent.has(key)) return;
            sent.add(key);
            console.log(`📨 [任務] ${text}`);
            notifyMaster(bot, text);
        },
        clear(...keys) {
            for (const key of keys) sent.delete(key);
        },
        clearAll() {
            sent.clear();
        }
    };
}

module.exports = { TASK_CONFIG, pause, readTask, positionText, dimensionName, createNotices };
