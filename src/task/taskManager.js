// 任務模式：讀側邊欄 → 沒任務就蹲下左鍵接取 → 依 tasks.js 執行步驟 → 等進度完成 →
// 等抽獎加碼發完 → 私訊主人賺了多少 → 回家待命，接著接下一個任務。
// 與挖土主循環（fsm）互斥，由 commands 的 task / go / stop 指令切換。
//
// 分工：accept.js 接任務、steps.js 執行步驟（走位在 movement.js）、payout.js 等獎金與回報。
const config = require('../../config');
const { haltBot, errorMessage, notifyMaster, sleep } = require('../core/utils');
const { trackBorrowed, getBorrowed } = require('../core/items');
const { describeTask, findTaskRule } = require('./taskInfo');
const { getTaskRules, addPendingSkipRule } = require('./taskRules');
const { TASK_CONFIG, pause, readTask, createNotices, positionText } = require('./shared');
const { acceptTask } = require('./accept');
const { warpHome } = require('./home');
const { restockFood } = require('../core/autoEat');
const { runSteps, stopWorkers } = require('./steps');
const { returnToChests } = require('./borrow');
const { waitForTaskEnd, waitForPayout, reportResult } = require('./payout');
const { storeAtBase } = require('./store');
const { NEED_TOOL_EVENT } = require('./harvest');
const { GIVE_UP_EVENT } = require('./craftCycle');
const { checkAndSupply } = require('../mining/supplies');
const { recentLines, recentLogLines, writeEventLog, logFileName } = require('../core/logFile');
const { checkQuota } = require('./dailyQuota');
const { mendAfterTask } = require('./mendRepair');
const idleSpot = require('./idleSpot'); // 用 idleSpot.xxx 呼叫，測試才換得掉

const state = {
    running: false,
    bot: null,
    generation: 0,
    idleReturnTried: null, // 閒著時已經試著還過的那批借用紀錄（同一批只試一次）
    lastSkipAt: 0,
    skipBlockedUntil: 0,
    unknownTask: null, // { key, since }：目前遇到的沒設定任務，從什麼時候開始
    restartRequested: false, // 任務中死亡：這次嘗試作廢，重生後從第一步重來
    resupplyRequested: false, // dig 時工具壞了：這次嘗試作廢，回基地補給後從第一步重來
    lastResupplyAt: 0,
    removeToolWatcher: null,
    notices: null,
    removeDeathRecovery: null,
    removeSkipWatcher: null,
    removeStuckWatcher: null,
    removeGiveUpWatcher: null,
    stuck: null,        // 卡住了：{ key, label, progress, total, minutes, logFile, reason? }，由 handleActiveTask 跳過任務
    abandonedKey: null  // 卡住但跳不掉的任務：任務換掉之前不再重跑步驟
};

// 補給後還是很快又缺工具（箱子裡的鎬子挖不動、一直壞），就停下來讓主人處理
const RESUPPLY_MIN_INTERVAL_MS = 5 * 60 * 1000;

// 伺服器回「[任務] 您沒有任務跳過次數了！」時的關鍵字
const SKIP_EXHAUSTED_TEXT = '沒有任務跳過次數';

// 任務中死亡：中斷這次嘗試，重生後從規則的第一步（通常是 /warp）重新做一次。
// 不用 /back：死亡地點不一定回得去（傳送失靈、回到危險的格子），重跑 /warp 比較穩。
// 短時間內一直死代表那裡有危險（火、岩漿、怪），停下來讓主人處理，不要一直送死。
const DEATH_RECOVERY = {
    restartDelayMs: 3000,      // 重生後等一下再重跑步驟，太快伺服器可能還沒準備好
    maxDeaths: 300,
    windowMs: 10 * 60 * 1000   // maxDeaths 次死亡發生在這段時間內就停止任務模式
};

function isTaskLoopRunning() {
    return state.running;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @returns {boolean} 是否真的啟動（已在運行時回傳 false）
 */
function startTaskLoop(bot) {
    if (state.running) return false;
    state.running = true;
    state.bot = bot;
    state.unknownTask = null;
    const generation = ++state.generation;
    const isActive = () => state.running && state.generation === generation;

    console.log('🔄 [任務] 任務模式啟動。');
    state.notices = createNotices(bot);
    state.removeDeathRecovery = installDeathRecovery(bot, isActive);
    state.removeSkipWatcher = installSkipWatcher(bot, isActive);
    state.removeToolWatcher = installToolWatcher(bot, isActive);
    state.removeStuckWatcher = installStuckWatcher(bot, isActive);
    state.removeGiveUpWatcher = installGiveUpWatcher(bot, isActive);
    state.stuck = null;
    state.abandonedKey = null;
    runLoop(bot, isActive, state.notices).catch((err) => console.error('❌ [任務] 循環意外結束：', err));
    return true;
}

function stopTaskLoop() {
    if (!state.running) return;
    state.running = false;
    state.generation += 1;
    stopWorkers();
    haltBot(state.bot);
    if (state.removeDeathRecovery) state.removeDeathRecovery();
    state.removeDeathRecovery = null;
    if (state.removeSkipWatcher) state.removeSkipWatcher();
    state.removeSkipWatcher = null;
    if (state.removeToolWatcher) state.removeToolWatcher();
    state.removeToolWatcher = null;
    if (state.removeStuckWatcher) state.removeStuckWatcher();
    state.removeStuckWatcher = null;
    if (state.removeGiveUpWatcher) state.removeGiveUpWatcher();
    state.removeGiveUpWatcher = null;
    state.bot = null;
    state.notices = null;
    console.log('🛑 [任務] 任務模式已停止。');
}

/**
 * 監聽死亡：要求目前的任務從第一步重來；短時間死太多次就關掉任務模式。回傳移除監聽的函式。
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 */
function installDeathRecovery(bot, isActive) {
    const deaths = [];

    const onDeath = () => {
        if (!isActive()) return;
        const now = Date.now();
        deaths.push(now);
        while (deaths.length > 0 && now - deaths[0] > DEATH_RECOVERY.windowMs) deaths.shift();

        if (deaths.length >= DEATH_RECOVERY.maxDeaths) {
            const text = `💀 任務中 ${DEATH_RECOVERY.windowMs / 60000} 分鐘內死了 ${deaths.length} 次，那裡可能有危險，已關閉任務模式，請檢查後再私訊 task。`;
            console.log(`📨 [任務] ${text}`);
            notifyMaster(bot, text);
            stopTaskLoop();
            return;
        }
        state.restartRequested = true;
        stopWorkers();
        console.log(`💀 [任務] BOT 死亡（第 ${deaths.length} 次），重生後從第一步重新開始`);
        notifyMaster(bot, '💀 任務中死亡，重生後從第一步（/warp）重新開始。');
    };

    bot.on('death', onDeath);
    return () => bot.removeListener('death', onDeath);
}

/**
 * 監聽 dig 發出的「沒有挖得動的工具」：這次嘗試作廢，由 restartAfterDeath 回基地補給後從第一步重來。
 * 回傳移除監聽的函式。
 */
function installToolWatcher(bot, isActive) {
    const onNeedTool = ({ block, tool, what }) => {
        if (!isActive()) return;
        if (tool) {
            // harvest 指定的工具（例如剪刀）壞了：不用補鎬子，從第一步重來，開頭的 take 步驟會再去借一把
            console.log(`✂️ [任務] ${tool} 壞了（${what || `採 ${block} 要用`}），從第一步重新開始（take 步驟會再去借）`);
            state.resupplyRequested = { tool };
        } else {
            console.log(`🪓 [任務] 沒有挖得動 ${block} 的工具，回基地補給後從第一步重新開始`);
            state.resupplyRequested = true;
        }
        state.restartRequested = true;
        stopWorkers();
    };
    bot.on(NEED_TOOL_EVENT, onNeedTool);
    return () => bot.removeListener(NEED_TOOL_EVENT, onNeedTool);
}

/**
 * 卡住判斷：同一個任務（任務名稱＋目標）的進度 stuckMs 內都沒變就算卡住，同一段卡住只回報一次。
 * 進度一變、或換了任務就重新計時。
 * 斷線重連、任務模式重開不會歸零（tracker 放在模組層）；但沒在看的空檔（超過 gapMs 沒更新，例如斷線很久）不算進去。
 * @param {number} stuckMs
 * @param {number} [gapMs]
 */
function createStuckTracker(stuckMs, gapMs = 2 * 60 * 1000) {
    let current = null; // { key, progress, since, lastSeen, reported }
    return {
        /** 回傳 true 代表這次剛判定為卡住。 */
        update(key, progress, now = Date.now()) {
            if (!current || current.key !== key || current.progress !== progress) {
                current = { key, progress, since: now, lastSeen: now, reported: false };
                return false;
            }
            const gap = now - current.lastSeen;
            if (gap > gapMs) current.since += gap; // 沒在看的空檔不算
            current.lastSeen = now;
            if (current.reported || now - current.since < stuckMs) return false;
            current.reported = true;
            return true;
        },
        reset() {
            current = null;
        },
        minutes(now = Date.now()) {
            return current ? Math.round((now - current.since) / 60000) : 0;
        }
    };
}

// 放在模組層：斷線重連後任務模式重開，同一個任務、同一個進度會接著算，不會從 0 重新計時
const stuckTracker = createStuckTracker(TASK_CONFIG.stuckMs);

const taskKey = (info) => `${info.taskName}|${info.targetName}`;

/**
 * 每 stuckCheckMs 看一次側邊欄：有設定步驟的任務進度 stuckMs 都沒動，就中斷這次嘗試，
 * 交給 handleActiveTask 跳過任務並私訊主人（不讓 BOT 一直空轉，例如合成一直失敗、走不到定點）。
 * 回傳移除監聽的函式。
 */
function installStuckWatcher(bot, isActive) {
    const tracker = stuckTracker;
    const timer = setInterval(() => {
        if (!isActive()) return;
        const info = readTask(bot);
        if (!info || info.status !== 'active') {
            if (info && info.status !== 'unknown' && info.status !== 'loading') tracker.reset();
            return;
        }
        const rule = findTaskRule(getTaskRules(), info);
        const key = taskKey(info);
        if (state.abandonedKey && state.abandonedKey !== key) state.abandonedKey = null; // 任務換了
        if (!rule || rule.skip || rule.idle || state.abandonedKey === key) {
            tracker.reset();
            return;
        }
        if (!tracker.update(key, info.progress)) return;
        state.stuck = { key, label: describeTask(info), progress: info.progress, total: info.total, minutes: tracker.minutes() };
        console.log(`🧊 [任務] ${state.stuck.label} 進度 ${state.stuck.minutes} 分鐘都沒動，判定卡住，準備跳過`);
        state.stuck.logFile = writeStuckLog(bot, state.stuck, rule); // 停下工作前先記下現場
        state.restartRequested = true; // 中斷這次嘗試
        stopWorkers();
    }, TASK_CONFIG.stuckCheckMs);
    return () => clearInterval(timer);
}

/**
 * 監聽步驟發出的「做不下去」（例如合成循環的材料合成區、倉儲都沒有了）：不用等 20 分鐘，
 * 馬上寫一筆卡住記錄（logs/卡住/），中斷這次嘗試，交給 handleActiveTask 跳過任務。回傳移除監聽的函式。
 */
function installGiveUpWatcher(bot, isActive) {
    const onGiveUp = ({ reason }) => {
        if (!isActive() || state.stuck) return;
        const info = readTask(bot);
        if (!info || info.status !== 'active') return;
        const rule = findTaskRule(getTaskRules(), info) || {};
        state.stuck = { key: taskKey(info), label: describeTask(info), progress: info.progress, total: info.total, minutes: stuckTracker.minutes(), reason };
        console.log(`🧊 [任務] ${state.stuck.label} 做不下去（${reason}），準備跳過`);
        state.stuck.logFile = writeStuckLog(bot, state.stuck, rule);
        state.restartRequested = true;
        stopWorkers();
    };
    bot.on(GIVE_UP_EVENT, onGiveUp);
    return () => bot.removeListener(GIVE_UP_EVENT, onGiveUp);
}

/** 卡住的說明：做不下去就寫原因，不然寫幾分鐘沒動。 */
function stuckText(stuck, progress) {
    return stuck.reason ? `做不下去（${stuck.reason}，進度 ${progress}）` : `卡住 ${stuck.minutes} 分鐘（進度停在 ${progress}）`;
}

/** 小黑窗最近的警告/錯誤（去掉重複），附在卡住回報裡。 */
function recentProblems(limit = 2) {
    const lines = recentLines((line) => /⚠️|❌|🔍/.test(line), 20).map((line) => line.trim());
    return [...new Set(lines.reverse())].slice(0, limit).map((line) => (line.length > 120 ? `${line.slice(0, 120)}…` : line));
}

/**
 * 卡住時另外存一份記錄（logs/卡住/日期_時間_任務.txt）：任務、進度、BOT 位置與手上、身上物品、附近生物、
 * 這條規則的步驟，以及小黑窗最近 300 行。回傳檔案路徑。
 */
function writeStuckLog(bot, stuck, rule) {
    const safe = (fn) => {
        try {
            return fn();
        } catch (err) {
            return `（讀不到：${errorMessage(err)}）`;
        }
    };
    const progress = stuck.total ? `${stuck.progress} / ${stuck.total}` : `${stuck.progress}`;
    const position = safe(() => positionText(bot));
    const held = safe(() => (bot.heldItem ? `${bot.heldItem.name}×${bot.heldItem.count}` : '空'));
    const health = safe(() => `血量 ${bot.health ?? '?'}、飽食度 ${bot.food ?? '?'}`);
    const items = safe(() => {
        const counts = {};
        for (const item of bot.inventory.items()) counts[item.name] = (counts[item.name] || 0) + item.count;
        return Object.entries(counts).map(([name, count]) => `${name}×${count}`).join('、') || '無';
    });
    const nearby = safe(() => Object.values(bot.entities || {})
        .filter((entity) => entity !== bot.entity && entity.position && bot.entity && entity.position.distanceTo(bot.entity.position) <= 16)
        .map((entity) => ({ entity, distance: entity.position.distanceTo(bot.entity.position) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 20)
        .map(({ entity, distance }) => `${entity.name || entity.username || entity.type}（${distance.toFixed(1)} 格${entity.health != null ? `、血 ${entity.health}` : ''}）`)
        .join('、') || '無');
    const content = [
        `🧊 任務卡住：${stuck.label}`,
        stuck.reason ? `做不下去：${stuck.reason}（進度 ${progress}）` : `進度停在 ${progress}，${stuck.minutes} 分鐘沒動`,
        `時間：${new Date().toLocaleString()}`,
        `BOT 位置：${position}　手上：${held}　${health}`,
        `身上物品：${items}`,
        `附近 16 格內：${nearby}`,
        `規則步驟：${safe(() => JSON.stringify(rule.steps || []))}`,
        '',
        '========== 小黑窗最近 300 行 ==========',
        ...recentLogLines(300),
        ''
    ].join('\n');
    const file = writeEventLog('卡住', stuck.label, content);
    if (file) console.log(`📝 [任務] 卡住的現場記錄存在：${file}`);
    return file;
}

/**
 * 卡住了：停下工作、還借來的東西，送 /qskip 跳過並私訊主人。跳不掉（次數用完）就回家待命，
 * 這個任務換掉之前不再重跑步驟。
 */
async function handleStuck(bot, borrowed, isActive, notices) {
    const stuck = state.stuck;
    state.stuck = null;
    state.restartRequested = false;
    stopWorkers();
    haltBot(bot);
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    await giveBack(bot, borrowed, isActive, notices);
    if (!isActive()) return;

    const progress = stuck.total ? `${stuck.progress} / ${stuck.total}` : `${stuck.progress}`;
    const problems = recentProblems();
    const detail = problems.length > 0 ? ` 最近的問題：${problems.join(' ｜ ')}` : '';
    state.abandonedKey = stuck.key; // 跳過成功就換任務了；跳不掉也不再重跑

    if (Date.now() < state.skipBlockedUntil) {
        notifyMaster(bot, `🧊 ${stuck.label} ${stuckText(stuck, progress)}，跳過次數用完，回家待命到任務換掉。${detail}`);
    } else {
        console.log(`⏭️ [任務] 卡住，執行 /qskip：${stuck.label}`);
        bot.chat('/qskip');
        state.lastSkipAt = Date.now();
        await pause(TASK_CONFIG.homeWaitMs, isActive);
        if (!isActive()) return;
        const after = readTask(bot);
        if (after && after.status === 'active' && taskKey(after) === stuck.key) {
            notifyMaster(bot, `🧊 ${stuck.label} ${stuckText(stuck, progress)}，/qskip 沒跳掉（次數用完？），回家待命到任務換掉。${detail}`);
        } else {
            notifyMaster(bot, `🧊 ${stuck.label} ${stuckText(stuck, progress)}，已 /qskip 跳過，繼續下一個任務。${detail}`);
            return;
        }
    }
    await warpHome(bot, isActive, { notify: (text) => notifyMaster(bot, text) });
    if (!isActive()) return;
    await restockFood(bot, isActive); // 回到基地順便補牛排（夠的話不動）
}

/**
 * 監聽「跳過次數用完」的系統訊息：之後一段時間不再送 /qskip，時間到再試一次。
 * 回傳移除監聽的函式。
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 */
function installSkipWatcher(bot, isActive) {
    const onMessage = (message) => {
        if (!isActive() || !String(message).includes(SKIP_EXHAUSTED_TEXT)) return;
        const alreadyBlocked = Date.now() < state.skipBlockedUntil;
        state.skipBlockedUntil = Date.now() + TASK_CONFIG.skipExhaustedRetryMs;
        if (!alreadyBlocked) {
            console.log(`🚫 [任務] 跳過次數用完，${TASK_CONFIG.skipExhaustedRetryMs / 60000} 分鐘後再試 /qskip`);
        }
    };
    bot.on('messagestr', onMessage);
    return () => bot.removeListener('messagestr', onMessage);
}

/** tasks.js 更新後呼叫：之前提醒過的事（沒設定的任務、步驟失敗）重新允許提醒。 */
function resetTaskNotices() {
    if (state.notices) state.notices.clearAll();
}

const QUOTA_WAIT_MS = 60 * 1000;
const LIMIT_WAIT_MS = 5 * 60 * 1000;

/** 每日額度還能不能接任務；停下、恢復各私訊一次。 */
function takeQuota(notices) {
    const quota = checkQuota({ diamondSeenAt: state.diamondSeenAt || 0 });
    const day = logFileName();
    if (!quota.take) {
        state.quotaHeldDay = day;
        notices.once(`quota:${day}`, `⏸️ ${quota.reason}。`);
        return false;
    }
    if (state.quotaHeldDay === day) {
        state.quotaHeldDay = null;
        notices.once(`quota-resume:${day}`, `💎 鑽石時段到了，繼續接任務（今天已完成 ${quota.done} 個）。`);
    }
    return true;
}

async function runLoop(bot, isActive, notices) {
    let lastWaitingLog = '';
    const logWaiting = (key, text) => {
        if (lastWaitingLog === key) return;
        lastWaitingLog = key;
        console.log(text);
    };

    while (isActive()) {
        try {
            const info = readTask(bot);
            // 鑽石時段的提示只在進行中任務的獎勵那行：看到就記下時間（停下不接任務時看不到）
            if (info && info.bonus === '鑽石') state.diamondSeenAt = Date.now();
            if (state.limitSince && info && !['limit', 'unknown', 'loading'].includes(info.status)) {
                // 記下上限解除的時間，看得出伺服器幾點重置每日任務
                const since = new Date(state.limitSince).toLocaleString('zh-TW', { hour12: false });
                const text = `🔓 每日任務上限解除了（現在 ${new Date().toLocaleTimeString('zh-TW', { hour12: false })}，${since} 開始達到上限），繼續接任務。`;
                state.limitSince = 0;
                console.log(`📨 [任務] ${text}`);
                notifyMaster(bot, text);
            }
            if (await returnWhileIdle(bot, info, isActive, notices)) continue;
            if (!info || info.status === 'unknown') {
                logWaiting('unknown', '⏳ [任務] 讀不到側邊欄的任務資訊，等待中...（/info 可以開關側邊欄）');
            } else if (info.status === 'loading') {
                logWaiting('loading', '⏳ [任務] 任務資訊讀取中，等待...');
            } else if (info.status === 'none') {
                logWaiting(`none:${info.taskName}`, `⏳ [任務] 目前不能接任務（${describeTask(info)}），等待中...`);
                await idleSpot.goIdle(bot, isActive, `不能接任務：${describeTask(info)}`);
            } else if (info.status === 'cooldown') {
                // 倒數每秒都在變，不能拿時間當成「同一件事」的判斷，不然會一直印
                const waitMs = info.cooldownMs === null
                    ? TASK_CONFIG.pollMs
                    : Math.min(info.cooldownMs + TASK_CONFIG.cooldownExtraMs, TASK_CONFIG.cooldownMaxWaitMs);
                logWaiting('cooldown', `⏳ [任務] 任務冷卻中，${Math.ceil(waitMs / 1000)} 秒後再看任務清單`);
                await idleSpot.goIdle(bot, isActive, '任務冷卻中');
                await pause(waitMs, isActive);
                continue;
            } else if (info.status === 'limit') {
                // 今天的任務做滿了：再點地板也接不到。任務模式保持開著，5 分鐘看一次側邊欄，重置後自動接著做
                if (!state.limitSince) state.limitSince = Date.now();
                const limit = info.dailyLimit ? `（${info.dailyLimit} 個）` : '';
                notices.once(`limit:${logFileName()}`, `🏁 已達每日任務上限${limit}，任務模式保持開著，任務重置後自動繼續。`);
                await idleSpot.goIdle(bot, isActive, '已達每日任務上限');
                await pause(LIMIT_WAIT_MS, isActive);
                continue;
            } else if (info.status === 'available' && !takeQuota(notices)) {
                // 今天解到 LIMIT - RESERVE 個，最後幾個留給鑽石時段：先等，一分鐘看一次
                await idleSpot.goIdle(bot, isActive, '留額度給鑽石時段');
                await pause(QUOTA_WAIT_MS, isActive);
                continue;
            } else if (info.status === 'available') {
                lastWaitingLog = '';
                await idleSpot.leaveIdle(bot, isActive, '有任務可以接');
                if (!isActive()) continue;
                await acceptTask(bot, isActive, notices, { storeItems: () => storeAtBase(bot, isActive) });
                continue;
            } else {
                await handleActiveTask(bot, info, isActive, notices, logWaiting);
            }
        } catch (err) {
            console.error('❌ [任務] 處理任務時發生錯誤：', errorMessage(err));
            stopWorkers();
            haltBot(bot);
        }
        await pause(TASK_CONFIG.pollMs, isActive);
    }
}

// 閒著（冷卻中、不能接、達到上限）才順便歸還的狀態；任務進行中就繼續做、有任務可接就先接（結束時一起還），不浪費時間
const IDLE_RETURN_STATUSES = ['cooldown', 'none', 'limit'];

/**
 * 身上還有沒還的借用紀錄（重開 BOT 前借的、或上次沒還成的），而且現在閒著：先去還，還完回家待機。
 * 同一批紀錄只試一次，還不回去（箱子滿了…）就等下一個任務結束再一起還，不要每次看側邊欄都跑一趟。
 * @returns {Promise<boolean>} 有去還（呼叫端重新看一次側邊欄）
 */
async function returnWhileIdle(bot, info, isActive, notices, { goHome = () => warpHome(bot, isActive, { notify: (text) => notifyMaster(bot, text) }) } = {}) {
    const records = getBorrowed();
    if (records.length === 0 || state.idleReturnTried === records) return false;
    if (!info || !IDLE_RETURN_STATUSES.includes(info.status)) return false;
    state.idleReturnTried = records;
    console.log(`📤 [任務] 現在沒任務在做（${describeTask(info)}），先把之前借的東西還回去再待機`);
    await giveBack(bot, records, isActive, notices);
    if (!isActive()) return true;
    await goHome();
    return true;
}

async function handleActiveTask(bot, info, isActive, notices, logWaiting) {
    const rule = findTaskRule(getTaskRules(), info);
    const label = describeTask(info);

    if (!rule) {
        handleUnknownTask(bot, info, label, notices);
        await idleSpot.goIdle(bot, isActive, `沒設定的任務：${label}`);
        return;
    }
    state.unknownTask = null;

    if (state.stuck) {
        await handleStuck(bot, [], isActive, notices);
        return;
    }
    if (state.abandonedKey === taskKey(info)) {
        logWaiting(`abandoned:${label}`, `💤 [任務] 「${label}」卡住過、跳不掉，等任務換掉（私訊 task 兩次可以重新開始）`);
        await idleSpot.goIdle(bot, isActive, `卡住跳不掉：${label}`);
        return;
    }

    if (rule.skip) {
        const blockedMs = state.skipBlockedUntil - Date.now();
        if (blockedMs > 0) {
            logWaiting(`skip-exhausted:${label}`,
                `💤 [任務] 想跳過「${label}」但次數用完，約 ${Math.ceil(blockedMs / 60000)} 分鐘後再試`);
            await idleSpot.goIdle(bot, isActive, `跳過次數用完：${label}`);
            return;
        }
        if (Date.now() - state.lastSkipAt > TASK_CONFIG.skipCooldownMs) {
            console.log(`⏭️ [任務] 設定為跳過：${label}，執行 /qskip`);
            bot.chat('/qskip');
            state.lastSkipAt = Date.now();
        }
        return;
    }

    if (rule.idle) {
        logWaiting(`idle:${label}`, `💤 [任務] 設定為原地等待：${label}`);
        await idleSpot.goIdle(bot, isActive, `設定為等待的任務：${label}`);
        return;
    }

    // 剛完成的任務可能還在側邊欄停留一下，不要重跑步驟
    if (info.total && info.progress >= info.total) {
        logWaiting(`full:${label}`, `⏳ [任務] 進度已滿，等待側邊欄更新：${label}`);
        return;
    }

    // 在待機點的話先回基地（步驟、借東西都從基地出發）
    await idleSpot.leaveIdle(bot, isActive, `要做任務「${label}」`);
    if (!isActive()) return;
    console.log(`📋 [任務] 開始執行：${label}`);
    // take 步驟從箱子借的東西，任務結束（或步驟失敗）後放回去；上次沒還成的（含重開 BOT 前借的）接著放進來一起還
    const borrowed = [...getBorrowed()];
    trackBorrowed(borrowed); // 還沒還之前，存倉（舊倉儲區、分類倉儲）都不會存走或丟掉；也會存檔，重開 BOT 還記得
    state.restartRequested = false;
    // 這次嘗試是否還有效：任務模式關掉或 BOT 死掉都算結束
    const attemptActive = () => isActive() && !state.restartRequested;
    try {
        await runSteps(bot, rule.steps || [], attemptActive, borrowed);
    } catch (err) {
        stopWorkers();
        haltBot(bot);
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow); // 重試時重新打開選單
        if (!isActive()) return;
        if (state.stuck) {
            await handleStuck(bot, borrowed, isActive, notices);
            return;
        }
        if (state.restartRequested) {
            await restartAfterDeath(bot, borrowed, isActive, notices);
            return;
        }
        await giveBack(bot, borrowed, isActive, notices);
        // 私訊只發一次；小黑窗每次都印，卡住記錄才看得到原因
        console.log(`⚠️ [任務] 步驟失敗：${errorMessage(err)}，${Math.round(TASK_CONFIG.stepFailCooldownMs / 1000)} 秒後重試`);
        notices.once(`step-failed:${label}`, `任務步驟失敗：${errorMessage(err)}，1 分鐘後重試。`);
        await pause(TASK_CONFIG.stepFailCooldownMs, isActive);
        return;
    }
    if (!isActive()) return;

    const ending = await waitForTaskEnd(bot, info, attemptActive);
    stopWorkers();
    haltBot(bot);
    if (!isActive()) return;
    if (state.stuck) {
        await handleStuck(bot, borrowed, isActive, notices);
        return;
    }
    if (state.restartRequested) {
        await restartAfterDeath(bot, borrowed, isActive, notices);
        return;
    }
    if (!ending) {
        await giveBack(bot, borrowed, isActive, notices);
        return;
    }

    console.log('🎰 [任務] 任務結束，等待獎金與抽獎加碼入帳...');
    const endEmeralds = await waitForPayout(bot, isActive);
    if (!isActive()) return;

    reportResult(bot, ending.last, ending.baselineEmeralds, endEmeralds);
    notices.clear(`step-failed:${label}`);
    // 身上有修補附魔、耐久不到一半的：去經驗農場站著修（修不動就回裝備區換好一點的）。
    // 要在歸還之前：借來的劍、鎬還完就不在身上了（1/1 17:24 借的鑽石劍 17:27 就放回箱子，一直沒修到快壞）
    await mendAfterTask(bot, isActive, { notify: (text) => notifyMaster(bot, text) });
    if (!isActive()) return;
    // 抽獎發完才歸還：箱子可能在別的傳送點（例如裝備區的劍），傳送走會錯過抽獎訊息
    await giveBack(bot, borrowed, isActive, notices);
    if (!isActive()) return;

    if (rule.storeAfter) {
        await storeAtBase(bot, isActive); // 存完留在基地待命（不會開始挖土）
        return;
    }

    await warpHome(bot, isActive, { notify: (text) => notifyMaster(bot, text) });
    if (!isActive()) return;
    await restockFood(bot, isActive); // 回到基地順便補牛排（夠的話不動）
}

/**
 * 沒設定的任務：先提醒主人；等 unknownAutoSkipMs 還是沒加規則，就自動寫進 tasks.js 的待新增區設成 skip，
 * 下一輪就會照新規則 /qskip。主人之後可以在待新增區改成真正的步驟。
 */
function handleUnknownTask(bot, info, label, notices) {
    const key = `${info.taskName}|${info.targetName}`;
    if (!state.unknownTask || state.unknownTask.key !== key) state.unknownTask = { key, since: Date.now() };
    const minutes = Math.round(TASK_CONFIG.unknownAutoSkipMs / 60000);
    notices.once(`unknown:${key}`,
        `遇到還沒設定的任務：${label}。請加到 tasks.js，或手動 /qskip；${minutes} 分鐘內沒設定會自動加到待新增區並跳過。`);

    if (Date.now() - state.unknownTask.since < TASK_CONFIG.unknownAutoSkipMs) return;
    const matchText = info.targetName || info.taskName;
    const result = addPendingSkipRule(matchText);
    state.unknownTask = null;
    const text = result.ok
        ? `⏭️ 任務「${label}」等了 ${minutes} 分鐘沒設定，已在 tasks.js 待新增區加上 { match: '${matchText}', skip: true }。`
        : `⚠️ 任務「${label}」想自動加成 skip 但失敗：${result.reason}`;
    console.log(`📨 [任務] ${text}`);
    notifyMaster(bot, text);
}

/**
 * 死亡後收尾：等重生，把身上還留著的借用物品還回去（有 keepInventory 時才會還在），
 * 然後回到主循環；下一輪讀到同一個任務就會從第一步重跑。
 */
async function restartAfterDeath(bot, borrowed, isActive, notices) {
    await sleep(DEATH_RECOVERY.restartDelayMs);
    if (!isActive()) return;
    await giveBack(bot, borrowed, isActive, notices);
    if (!isActive()) return;
    if (state.resupplyRequested) {
        const request = state.resupplyRequested;
        state.resupplyRequested = false;
        if (!(await resupplyTools(bot, isActive, request))) return;
    }
    state.restartRequested = false;
    console.log('🔁 [任務] 從第一步重新開始');
}

/**
 * 工具壞了：回基地從裝備區補鎬子（和挖土模式同一套補給）。補不到、或補完很快又缺，就關掉任務模式並私訊主人。
 * @returns {Promise<boolean>} 補好了可以重來
 */
async function resupplyTools(bot, isActive, request = true) {
    // 「剛補過」只算真的補成功的那次：補給失敗（找不到告示牌、箱子打不開）不算，
    // 不然主人修好後私訊 task，第一次缺工具就會被當成「剛補完又缺」直接關掉（實測）
    const tooSoon = Date.now() - state.lastResupplyAt < RESUPPLY_MIN_INTERVAL_MS;
    if (request.tool) state.lastResupplyAt = Date.now(); // 剪刀這類靠 take 重借，不知道借不借得到，照舊從這裡算
    if (tooSoon && request.tool) {
        const text = `✂️ ${request.tool} 重拿之後 ${RESUPPLY_MIN_INTERVAL_MS / 60000} 分鐘內又沒了（任務開頭有沒有 take ['${request.tool}']？裝備區還有嗎？），已關閉任務模式，請檢查。`;
        console.log(`📨 [任務] ${text}`);
        notifyMaster(bot, text);
        stopTaskLoop();
        return false;
    }
    if (request.tool) return true; // 從第一步重來時 take 步驟會去借
    if (tooSoon) {
        const text = `🪓 剛補給完工具，${RESUPPLY_MIN_INTERVAL_MS / 60000} 分鐘內又挖不動了（裝備區的鎬子可能挖不動這種方塊），已關閉任務模式，請檢查。`;
        console.log(`📨 [任務] ${text}`);
        notifyMaster(bot, text);
        stopTaskLoop();
        return false;
    }
    const supplied = await checkAndSupply(bot, { isCancelled: () => !isActive() });
    if (!isActive()) return false;
    if (!supplied) {
        const text = '🪓 挖掘工具壞了，但回裝備區補不到鎬子（原因見上一則私訊），已關閉任務模式，處理好後再私訊 task。';
        console.log(`📨 [任務] ${text}`);
        notifyMaster(bot, text);
        stopTaskLoop();
        return false;
    }
    state.lastResupplyAt = Date.now();
    console.log('✅ [任務] 工具補好了');
    return true;
}

/** 把 take 步驟借來的東西放回箱子；放不回去的私訊主人（同一件事只提醒一次）。 */
async function giveBack(bot, borrowed, isActive, notices) {
    if (borrowed.length === 0) return;
    const problems = await returnToChests(bot, borrowed, isActive);
    // 箱子滿了放不回去的（漏斗一直補貨的公共箱）：剩下的就不算借的，交給存倉收進地下倉庫，不要一直帶著、每次回去試
    const full = problems.chestFull || new Set();
    const keep = borrowed.filter((record) => (problems.unreturned ? problems.unreturned.has(record) : problems.length > 0) && !full.has(record));
    if (full.size > 0) {
        const names = [...new Set([...full].flatMap((record) => record.names))].join('、');
        console.log(`📦 [歸還] 箱子滿了放不回去，剩下的 ${names} 不算借的了，存倉時收進地下倉庫`);
    }
    const others = problems.filter((text) => !/箱子可能滿了|destination full/i.test(text));
    if (others.length > 0) notices.once(`return:${others.join('|')}`, `借來的東西沒放回去：${others.join('；')}`);
    trackBorrowed(keep); // 都還了（或只剩箱子滿的）：之後存倉照常
}

module.exports = {
    startTaskLoop, stopTaskLoop, isTaskLoopRunning, resetTaskNotices,
    installDeathRecovery, installSkipWatcher, installToolWatcher, createStuckTracker,
    isResupplyRequested: () => state.resupplyRequested, DEATH_RECOVERY, TASK_CONFIG,
    getSkipBlockedUntil: () => state.skipBlockedUntil, returnWhileIdle,
    isRestartRequested: () => state.restartRequested
};
