// 工地：判斷 BOT 在不在藍圖旁邊、傳送過去、到了先開領地安全模式，以及開工前的比對。
const config = require('../../config');
const { waitForCondition } = require('../core/utils');
const { surveyNoteBlocks, surveyAlignment, describeNoteSurvey, surveyOffset, describeOffset, looksHidden } = require('./survey');
const { surveyWrongBlocks, wrongHint } = require('./wrongBlocks');
const safeMode = require('./safeMode'); // 用 safeMode.ensureSafeMode 呼叫，測試才換得掉
const shard = require('../core/shard'); // 用 shard.currentShard 呼叫，測試才換得掉
const siteShard = require('./siteShard'); // 工地分流（bp ts 37 設定，沒設看 SITE_COMMANDS 的 /ts）

const SITE_CONFIG = {
    siteMaxDistance: 160,     // BOT 離藍圖範圍這麼近（同維度）就算已經在工地
    chunkWaitMs: 4000,        // 到工地後等區塊載入
    minAlignment: 0.5,        // 現場已有的方塊，吻合比例低於這個就不蓋（位置可能對錯了）
    minAlignmentSample: 20,   // 現場至少有這麼多格對的才看吻合比例（全新空地不擋）
    shardWaitMs: 5000         // 設了工地分流、側邊欄卻讀不到分流（剛登入、在聽音樂盒換成別的側邊欄）：最多等這麼久
};

function pause(ms, isActive) {
    return waitForCondition(() => !isActive(), ms, () => false, 200);
}

/** BOT 離藍圖範圍的水平距離（在範圍內是 0）。 */
function distanceToSite(bot, bp) {
    const p = bot.entity.position;
    const dx = Math.max(bp.min.x - p.x, 0, p.x - (bp.max.x + 1));
    const dz = Math.max(bp.min.z - p.z, 0, p.z - (bp.max.z + 1));
    return Math.hypot(dx, dz);
}

function isAtSite(bot, bp) {
    if (!bot.entity || bot.game.dimension !== bp.dimension || distanceToSite(bot, bp) > SITE_CONFIG.siteMaxDistance) return false;
    return !wrongShard(bot);
}

/**
 * 確定在工地：座標在工地附近，而且（設了工地分流的話）側邊欄讀得到、是工地那個分流。
 * 讀不到分流就等一下；一直讀不到當作不確定（回傳 false，呼叫端照工地設定重新傳送一次）。
 * 12/31 22:29：剛登入側邊欄還沒出來、22:30 在基地聽音樂盒側邊欄被換掉，BOT 都在 88 分流同座標的地底（全是石頭）
 * 卻當成在工地，比對出 233 格「蓋錯」。
 */
async function isAtSiteForSure(bot, bp, isActive = () => true, timing = {}) {
    if (!isAtSite(bot, bp)) return false;
    const want = siteShard.siteShard();
    if (!want) return true;
    if (!bot.scoreboard) return !wrongShard(bot); // 沒有計分板功能（測試用的假 BOT）：照舊只看讀得到的
    const waitMs = timing.shardWaitMs ?? SITE_CONFIG.shardWaitMs;
    const since = Date.now();
    while (shard.currentShard(bot) === null && isActive() && Date.now() - since < waitMs) await pause(250, isActive);
    const now = shard.currentShard(bot);
    if (now === null) console.log(`🧭 [建築] 側邊欄讀不到分流（等了 ${Math.round(waitMs / 1000)} 秒），不確定在不在 ${want} 分流，照工地設定重新傳送`);
    return now === want;
}

/** 側邊欄看得到分流、而且不是工地那個分流（同一個座標在別的分流不算在工地）；讀不到或沒設定工地分流不算錯。 */
function wrongShard(bot) {
    const want = siteShard.siteShard();
    if (!want) return false;
    const now = shard.currentShard(bot);
    return now !== null && now !== want;
}

/**
 * 照 config.BUILD.SITE_COMMANDS 傳送到藍圖那裡（bp ts 設了工地分流，就把裡面的 /ts 換成那個分流）。
 * 「/ts 分流」這步先讀側邊欄：已經在那個分流就不送；讀得到分流就等側邊欄變成那個分流（不用等滿秒數）；
 * 側邊欄讀不到才照舊送出後等 wait 秒。
 */
async function travelToSite(bot, bp, isActive) {
    if (await isAtSiteForSure(bot, bp, isActive)) return { ok: true, traveled: false };
    if (!isActive()) return { ok: false, reason: '已停止' };
    const commands = siteShard.siteCommands();
    if (commands.length === 0) {
        return { ok: false, reason: `我不在藍圖附近（要在 ${bp.dimension}），config.js 的 BUILD.SITE_COMMANDS 還沒設定，請先用 /tpahere 帶我過去` };
    }
    const sent = await runSiteCommands(bot, isActive, commands);
    if (!sent.ok) return sent;
    if (!isAtSite(bot, bp)) {
        const p = bot.entity.position;
        if (wrongShard(bot)) return { ok: false, reason: `傳送完在 ${shard.currentShard(bot)} 分流，工地在 ${siteShard.siteShard()} 分流（bp ts 可以改工地分流）` };
        return { ok: false, reason: `傳送完在 ${bot.game.dimension} (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})，離藍圖 ${Math.round(distanceToSite(bot, bp))} 格，不在工地` };
    }
    return { ok: true, traveled: true };
}

/** 照工地設定送一遍傳送指令（/ts 分流 → /homes…）。還不知道要蓋哪個藍圖時也用（到了再挑最近的投影）。 */
async function runSiteCommands(bot, isActive, commands = siteShard.siteCommands()) {
    if (commands.length === 0) return { ok: false, reason: 'config.js 的 BUILD.SITE_COMMANDS 還沒設定' };
    for (const step of commands) {
        if (!isActive()) return { ok: false, reason: '已停止' };
        const shardMatch = String(step.cmd).trim().match(/^\/ts\s+(\d+)$/i);
        if (shardMatch) {
            const want = Number(shardMatch[1]);
            const now = shard.currentShard(bot);
            if (now === want) {
                console.log(`🧭 [建築] 前往工地：已經在 ${want} 分流，不用 ${step.cmd}`);
                continue;
            }
            if (now !== null) {
                console.log(`🌀 [建築] 前往工地：${step.cmd}（現在在 ${now} 分流）`);
                const switched = await shard.ensureShard(bot, want, isActive, { label: '建築' });
                if (!isActive()) return { ok: false, reason: '已停止' };
                if (!switched.ok) return { ok: false, reason: switched.reason };
                continue;
            }
        }
        console.log(`🌀 [建築] 前往工地：${step.cmd}`);
        bot.chat(step.cmd);
        await pause((step.wait || config.TELEPORT_WAIT_MS / 1000) * 1000, isActive);
    }
    return isActive() ? { ok: true } : { ok: false, reason: '已停止' };
}

/** 現場比對（只看不動）：給 bp check 和開工前用。 */
function inspect(bot, bp) {
    const alignment = surveyAlignment(bot, bp);
    const notes = surveyNoteBlocks(bot, bp);
    const ratio = alignment.checked > 0 ? alignment.matched / alignment.checked : 0;
    const wrong = surveyWrongBlocks(bot, bp).wrong.length;
    const offset = surveyOffset(bot, bp);
    return { alignment, ratio, notes, wrong, offset };
}

/** 現場整個跟投影錯開時給主人的說明。 */
function offsetText(offset) {
    return `現場的建築看起來比 BOT 讀到的投影${describeOffset(offset)}（平移後漏斗、箱子這類方塊對上 ${offset.matched} 格，原位只有 ${offset.base} 格）。`
        + 'Litematica 只在離開伺服器或換維度時才把投影位置存檔：在遊戲裡移動過投影的話，先換一次維度或重登，再 bp load';
}

/**
 * 比對前先看現場是不是還沒收到真的方塊（全是石頭）：是的話照工地設定重新傳送一次、等區塊載入再比（只重試一次）。
 * @param {(text: string) => void} [say] 要告訴主人的話
 */
async function inspectFresh(bot, bp, isActive = () => true, say = () => { }) {
    await refreshIfHidden(bot, bp, isActive, say);
    return inspect(bot, bp);
}

/**
 * 現場像是還沒收到真的方塊（全是石頭）就照工地設定重新傳送一次、等區塊載入（只試一次）。
 * 1/1 01:20 分類完 /warp 回基地（工地正上方約 40 格）後 bp wrong、bp check：石頭全吻合、其他 131 格全是石頭。
 * @returns {Promise<boolean>} 有沒有重新傳送
 */
async function refreshIfHidden(bot, bp, isActive = () => true, say = () => { }) {
    if (!looksHidden(bot, bp) || siteShard.siteCommands().length === 0) return false;
    const text = '現場的漏斗、中繼器、箱子這類方塊一個都沒對上、幾乎全是石頭，像是還沒收到真的方塊（剛登入、剛從遠處傳送過來常這樣），重新傳送一次再比對';
    console.log(`🔄 [建築] ${text}`);
    say(`🔄 ${text}`);
    const sent = await runSiteCommands(bot, isActive);
    if (isActive() && sent.ok) await pause(SITE_CONFIG.chunkWaitMs, isActive);
    return true;
}

function describeInspect({ alignment, ratio, notes, wrong = 0, offset = null }) {
    const hint = wrongHint(wrong);
    return `${offset ? `⚠️ ${offsetText(offset)}｜` : ''}全部方塊吻合 ${alignment.matched}/${alignment.checked}（${Math.round(ratio * 100)}%，沒載入 ${alignment.unloaded}）｜${hint ? `${hint}｜` : ''}${describeNoteSurvey(notes)}`;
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

    const report = await inspectFresh(bot, bp, isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };
    console.log(`🔍 [建築] 開工前比對：${describeInspect(report)}`);
    // 現場已經有一定數量的方塊，吻合度卻很低：位置多半對錯了，不要亂放。
    // 只看現場有方塊的格子：還沒蓋的空氣也算進去的話，從空地蓋起、還沒過半的建築會被誤擋
    if (report.offset) return { ok: false, reason: `${offsetText(report.offset)}。先不蓋` };
    const { matched, occupied } = report.alignment;
    const builtRatio = occupied > 0 ? matched / occupied : 0;
    if (matched >= SITE_CONFIG.minAlignmentSample && builtRatio < SITE_CONFIG.minAlignment) {
        return { ok: false, reason: `現場已有的方塊跟藍圖只吻合 ${Math.round(builtRatio * 100)}%，位置可能對錯了，先不蓋。私訊 bp check 看詳細` };
    }
    return { ok: true };
}

module.exports = { SITE_CONFIG, offsetText, pause, distanceToSite, isAtSite, isAtSiteForSure, travelToSite, runSiteCommands, inspect, inspectFresh, refreshIfHidden, describeInspect, arriveAtSite };
