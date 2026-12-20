// 任務模式：讀側邊欄 → 沒任務就蹲下左鍵接取 → 依 tasks.js 執行步驟 → 等進度完成 →
// 等抽獎加碼發完 → 私訊主人賺了多少 → 回家待命，接著接下一個任務。
// 與挖土主循環（fsm）互斥，由 commands 的 task / go / stop 指令切換。
//
// 分工：accept.js 接任務、steps.js 執行步驟（走位在 movement.js）、payout.js 等獎金與回報。
const config = require('../../config');
const { haltBot, errorMessage, notifyMaster, sleep } = require('../core/utils');
const { describeTask, findTaskRule } = require('./taskInfo');
const { getTaskRules, addPendingSkipRule } = require('./taskRules');
const { TASK_CONFIG, pause, readTask, createNotices } = require('./shared');
const { acceptTask } = require('./accept');
const { runSteps, stopWorkers } = require('./steps');
const { returnToChests } = require('./borrow');
const { waitForTaskEnd, waitForPayout, reportResult } = require('./payout');
const { storeAtBase } = require('./store');
const { NEED_TOOL_EVENT } = require('./harvest');
const { checkAndSupply } = require('../mining/supplies');

const state = {
    running: false,
    bot: null,
    generation: 0,
    lastSkipAt: 0,
    skipBlockedUntil: 0,
    unknownTask: null, // { key, since }：目前遇到的沒設定任務，從什麼時候開始
    restartRequested: false, // 任務中死亡：這次嘗試作廢，重生後從第一步重來
    resupplyRequested: false, // dig 時工具壞了：這次嘗試作廢，回基地補給後從第一步重來
    lastResupplyAt: 0,
    removeToolWatcher: null,
    notices: null,
    removeDeathRecovery: null,
    removeSkipWatcher: null
};

// 補給後還是很快又缺工具（箱子裡的稿子挖不動、一直壞），就停下來讓主人處理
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
    const onNeedTool = ({ block, tool }) => {
        if (!isActive()) return;
        if (tool) {
            // harvest 指定的工具（例如剪刀）壞了：不用補稿子，從第一步重來，開頭的 take 步驟會再去借一把
            console.log(`✂️ [任務] ${tool} 壞了（採 ${block} 要用），從第一步重新開始（take 步驟會再去借）`);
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
            if (!info || info.status === 'unknown') {
                logWaiting('unknown', '⏳ [任務] 讀不到側邊欄的任務資訊，等待中...（/info 可以開關側邊欄）');
            } else if (info.status === 'loading') {
                logWaiting('loading', '⏳ [任務] 任務資訊讀取中，等待...');
            } else if (info.status === 'none') {
                logWaiting(`none:${info.taskName}`, `⏳ [任務] 目前不能接任務（${describeTask(info)}），等待中...`);
            } else if (info.status === 'cooldown') {
                // 倒數每秒都在變，不能拿時間當成「同一件事」的判斷，不然會一直印
                const waitMs = info.cooldownMs === null
                    ? TASK_CONFIG.pollMs
                    : Math.min(info.cooldownMs + TASK_CONFIG.cooldownExtraMs, TASK_CONFIG.cooldownMaxWaitMs);
                logWaiting('cooldown', `⏳ [任務] 任務冷卻中，${Math.ceil(waitMs / 1000)} 秒後再看任務清單`);
                await pause(waitMs, isActive);
                continue;
            } else if (info.status === 'available') {
                lastWaitingLog = '';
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

async function handleActiveTask(bot, info, isActive, notices, logWaiting) {
    const rule = findTaskRule(getTaskRules(), info);
    const label = describeTask(info);

    if (!rule) {
        handleUnknownTask(bot, info, label, notices);
        return;
    }
    state.unknownTask = null;

    if (rule.skip) {
        const blockedMs = state.skipBlockedUntil - Date.now();
        if (blockedMs > 0) {
            logWaiting(`skip-exhausted:${label}`,
                `💤 [任務] 想跳過「${label}」但次數用完，約 ${Math.ceil(blockedMs / 60000)} 分鐘後再試`);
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
        return;
    }

    // 剛完成的任務可能還在側邊欄停留一下，不要重跑步驟
    if (info.total && info.progress >= info.total) {
        logWaiting(`full:${label}`, `⏳ [任務] 進度已滿，等待側邊欄更新：${label}`);
        return;
    }

    console.log(`📋 [任務] 開始執行：${label}`);
    const borrowed = []; // take 步驟從箱子借的東西，任務結束（或步驟失敗）後放回去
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
        if (state.restartRequested) {
            await restartAfterDeath(bot, borrowed, isActive, notices);
            return;
        }
        await giveBack(bot, borrowed, isActive, notices);
        notices.once(`step-failed:${label}`, `任務步驟失敗：${errorMessage(err)}，1 分鐘後重試。`);
        await pause(TASK_CONFIG.stepFailCooldownMs, isActive);
        return;
    }
    if (!isActive()) return;

    const ending = await waitForTaskEnd(bot, info, attemptActive);
    stopWorkers();
    haltBot(bot);
    if (!isActive()) return;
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
    // 抽獎發完才歸還：箱子可能在別的傳送點（例如裝備區的劍），傳送走會錯過抽獎訊息
    await giveBack(bot, borrowed, isActive, notices);
    if (!isActive()) return;

    if (rule.storeAfter) {
        await storeAtBase(bot, isActive); // 存完留在基地待命（不會開始挖土）
        return;
    }

    console.log(`🏠 [任務] 回家待命：${config.TASK_HOME_COMMAND}`);
    bot.chat(config.TASK_HOME_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, isActive);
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
 * 工具壞了：回基地從裝備區補稿子（和挖土模式同一套補給）。補不到、或補完很快又缺，就關掉任務模式並私訊主人。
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
        const text = `🪓 剛補給完工具，${RESUPPLY_MIN_INTERVAL_MS / 60000} 分鐘內又挖不動了（裝備區的稿子可能挖不動這種方塊），已關閉任務模式，請檢查。`;
        console.log(`📨 [任務] ${text}`);
        notifyMaster(bot, text);
        stopTaskLoop();
        return false;
    }
    const supplied = await checkAndSupply(bot, { isCancelled: () => !isActive() });
    if (!isActive()) return false;
    if (!supplied) {
        const text = '🪓 挖掘工具壞了，但回裝備區補不到稿子（原因見上一則私訊），已關閉任務模式，處理好後再私訊 task。';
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
    if (problems.length > 0) notices.once(`return:${problems.join('|')}`, `借來的東西沒放回去：${problems.join('；')}`);
}

module.exports = {
    startTaskLoop, stopTaskLoop, isTaskLoopRunning, resetTaskNotices,
    installDeathRecovery, installSkipWatcher, installToolWatcher,
    isResupplyRequested: () => state.resupplyRequested, DEATH_RECOVERY, TASK_CONFIG,
    getSkipBlockedUntil: () => state.skipBlockedUntil,
    isRestartRequested: () => state.restartRequested
};
