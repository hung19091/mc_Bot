// 工地：判斷 BOT 在不在藍圖旁邊、傳送過去、到了先開領地安全模式，以及開工前的比對。
const config = require('../../config');
const { waitForCondition } = require('../core/utils');
const { surveyNoteBlocks, surveyAlignment, describeNoteSurvey } = require('./survey');
const { surveyWrongBlocks, wrongHint } = require('./wrongBlocks');
const hover = require('./hover'); // 用 hover.xxx 呼叫，測試才換得掉
const safeMode = require('./safeMode'); // 用 safeMode.ensureSafeMode 呼叫，測試才換得掉

const SITE_CONFIG = {
    siteMaxDistance: 160,     // BOT 離藍圖範圍這麼近（同維度）就算已經在工地
    chunkWaitMs: 4000,        // 到工地後等區塊載入
    minAlignment: 0.5,        // 現場已有方塊時，吻合比例低於這個就不蓋（位置可能對錯了）
    minAlignmentSample: 20    // 現場至少有這麼多格對的才看吻合比例（全新空地不擋）
};

function pause(ms, isActive) {
    return waitForCondition(() => !isActive(), ms, () => false, 200);
}

// 切分流（/ts）後伺服器把 BOT 放回上次離開那個分流的位置；那個位置如果是半空中（例如飛著被撤退傳送走），
// 一到就會掉進虛空。前往工地這段時間受傷撤退先不要管（index.js 問 isTravellingToSite），讓這裡馬上送下一個傳送指令逃出來。
// （掉進虛空的傷害可能比這裡發現得還早，所以整段前往工地都不撤退，不是發現了才不撤退）
let travelling = false;

/** 正在照 SITE_COMMANDS 前往工地（受傷撤退先不要插手，不然撤退回基地、再切回來又掉進虛空，一直循環）。 */
function isTravellingToSite() {
    return travelling;
}

/** BOT 正在往虛空掉（或已經在世界底下）。剛傳送、區塊還沒載入時不算。 */
function fallingIntoVoid(bot) {
    if (!bot.entity) return false;
    const minY = bot.game && typeof bot.game.minY === 'number' ? bot.game.minY : -64;
    if (bot.entity.position.y < minY) return true;
    return !bot.entity.onGround && hover.isOverVoid(bot);
}

/** BOT 離藍圖範圍的水平距離（在範圍內是 0）。 */
function distanceToSite(bot, bp) {
    const p = bot.entity.position;
    const dx = Math.max(bp.min.x - p.x, 0, p.x - (bp.max.x + 1));
    const dz = Math.max(bp.min.z - p.z, 0, p.z - (bp.max.z + 1));
    return Math.hypot(dx, dz);
}

function isAtSite(bot, bp) {
    return Boolean(bot.entity) && bot.game.dimension === bp.dimension && distanceToSite(bot, bp) <= SITE_CONFIG.siteMaxDistance;
}

/** 照 config.BUILD.SITE_COMMANDS 傳送到藍圖那裡。 */
async function travelToSite(bot, bp, isActive) {
    if (isAtSite(bot, bp)) return { ok: true, traveled: false };
    const commands = config.BUILD.SITE_COMMANDS || [];
    if (commands.length === 0) {
        return { ok: false, reason: `我不在藍圖附近（要在 ${bp.dimension}），config.js 的 BUILD.SITE_COMMANDS 還沒設定，請先用 /tpahere 帶我過去` };
    }
    travelling = true;
    try {
        for (const [index, step] of commands.entries()) {
            if (!isActive()) return { ok: false, reason: '已停止' };
            console.log(`🌀 [建築] 前往工地：${step.cmd}`);
            bot.chat(step.cmd);
            const waitMs = (step.wait || config.TELEPORT_WAIT_MS / 1000) * 1000;
            const hasNext = index < commands.length - 1;
            // 等的時候一直看：掉進虛空就不等了，馬上送下一個指令（例如 /homes）傳送到安全的地方
            const fell = await waitForCondition(() => fallingIntoVoid(bot), waitMs, () => !isActive(), 100);
            if (!isActive()) return { ok: false, reason: '已停止' };
            if (fell) {
                const p = bot.entity.position;
                // 能飛就先停在空中（還沒掉到世界底下就不會受傷）
                if (hover.beginHover(bot)) console.log('🕊️ [建築] 先飛起來停住，不再往下掉');
                if (hasNext) {
                    console.log(`⚠️ [建築] 傳送到 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}) 底下是虛空，不等了，馬上送下一個指令`);
                } else {
                    console.log(`⚠️ [建築] ${step.cmd} 之後在 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})，底下是虛空`);
                    await pause(waitMs, isActive);
                }
            }
        }
        // 剛剛為了不掉下去飛起來的話，到了工地（底下有地板）就落地
        if (hover.isHovering(bot)) await hover.endHover(bot);
    } finally {
        travelling = false;
    }
    if (!isAtSite(bot, bp)) {
        const p = bot.entity.position;
        return { ok: false, reason: `傳送完在 ${bot.game.dimension} (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})，離藍圖 ${Math.round(distanceToSite(bot, bp))} 格，不在工地` };
    }
    return { ok: true, traveled: true };
}

/** 現場比對（只看不動）：給 bp check 和開工前用。 */
function inspect(bot, bp) {
    const alignment = surveyAlignment(bot, bp);
    const notes = surveyNoteBlocks(bot, bp);
    const ratio = alignment.checked > 0 ? alignment.matched / alignment.checked : 0;
    const wrong = surveyWrongBlocks(bot, bp).wrong.length;
    return { alignment, ratio, notes, wrong };
}

function describeInspect({ alignment, ratio, notes, wrong = 0 }) {
    const hint = wrongHint(wrong);
    return `全部方塊吻合 ${alignment.matched}/${alignment.checked}（${Math.round(ratio * 100)}%，沒載入 ${alignment.unloaded}）｜${hint ? `${hint}｜` : ''}${describeNoteSurvey(notes)}`;
}

/**
 * 到工地準備開工：傳送 → 開領地安全模式 → 等區塊載入 → 比對位置有沒有對。
 * @param {{safeMode?: boolean}} [options] safeMode：已經在工地時要不要也確認安全模式（第一次開工要，之後只在傳送後確認）
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function arriveAtSite(bot, bp, isActive, { safeMode: checkSafeMode = true } = {}) {
    const travel = await travelToSite(bot, bp, isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };
    if (!travel.ok) return travel;
    // 到了工地先關生怪：確認不了就不蓋（浮在空中放方塊時被怪打很麻煩）
    if (checkSafeMode || travel.traveled) {
        const safe = await safeMode.ensureSafeMode(bot, isActive);
        if (!isActive()) return { ok: false, reason: '已停止' };
        if (!safe.ok) return { ok: false, reason: `確認不了領地安全模式有沒有開：${safe.reason}。先不蓋，請看小黑窗的回覆內容` };
    }
    await pause(SITE_CONFIG.chunkWaitMs, isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };

    const report = inspect(bot, bp);
    console.log(`🔍 [建築] 開工前比對：${describeInspect(report)}`);
    // 現場已經有一定數量的方塊，吻合度卻很低：位置多半對錯了，不要亂放
    if (report.alignment.matched >= SITE_CONFIG.minAlignmentSample && report.ratio < SITE_CONFIG.minAlignment) {
        return { ok: false, reason: `現場跟藍圖只吻合 ${Math.round(report.ratio * 100)}%，位置可能對錯了，先不蓋。私訊 bp check 看詳細` };
    }
    return { ok: true };
}

module.exports = { SITE_CONFIG, pause, isTravellingToSite, fallingIntoVoid, distanceToSite, isAtSite, travelToSite, inspect, describeInspect, arriveAtSite };
