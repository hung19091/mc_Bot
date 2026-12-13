// 任務模式：讀側邊欄 → 沒任務就蹲下左鍵接取 → 依 tasks.js 執行步驟 → 等進度完成 →
// 等抽獎加碼發完 → 私訊主人賺了多少 → 回家待命，接著接下一個任務。
// 與挖土主循環（fsm）互斥，由 commands 的 task / go / stop 指令切換。
//
// 分工：accept.js 接任務、steps.js 執行步驟（走位在 movement.js）、payout.js 等獎金與回報。
const config = require('../../config');
const { haltBot, errorMessage } = require('../core/utils');
const { describeTask, findTaskRule } = require('./taskInfo');
const { getTaskRules } = require('./taskRules');
const { TASK_CONFIG, pause, readTask, createNotices } = require('./shared');
const { acceptTask } = require('./accept');
const { runSteps, stopWorkers } = require('./steps');
const { waitForTaskEnd, waitForPayout, reportResult } = require('./payout');
const { storeAllItemsToSignChest } = require('../mining/storage');

const state = {
    running: false,
    bot: null,
    generation: 0,
    lastSkipAt: 0,
    notices: null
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
    const generation = ++state.generation;
    const isActive = () => state.running && state.generation === generation;

    console.log('🔄 [任務] 任務模式啟動。');
    state.notices = createNotices(bot);
    runLoop(bot, isActive, state.notices).catch((err) => console.error('❌ [任務] 循環意外結束：', err));
    return true;
}

function stopTaskLoop() {
    if (!state.running) return;
    state.running = false;
    state.generation += 1;
    stopWorkers();
    haltBot(state.bot);
    state.bot = null;
    state.notices = null;
    console.log('🛑 [任務] 任務模式已停止。');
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
            } else if (info.status === 'none') {
                logWaiting(`none:${info.taskName}`, `⏳ [任務] 目前不能接任務（${describeTask(info)}），等待中...`);
            } else if (info.status === 'available') {
                lastWaitingLog = '';
                await acceptTask(bot, isActive, notices);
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
        notices.once(`unknown:${info.taskName}|${info.targetName}`,
            `遇到還沒設定的任務：${label}。請加到 tasks.js，或手動 /qskip。`);
        return;
    }

    if (rule.skip) {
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
    try {
        await runSteps(bot, rule.steps || [], isActive);
    } catch (err) {
        stopWorkers();
        haltBot(bot);
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow); // 重試時重新打開選單
        if (!isActive()) return;
        notices.once(`step-failed:${label}`, `任務步驟失敗：${errorMessage(err)}，1 分鐘後重試。`);
        await pause(TASK_CONFIG.stepFailCooldownMs, isActive);
        return;
    }
    if (!isActive()) return;

    const ending = await waitForTaskEnd(bot, info, isActive);
    stopWorkers();
    haltBot(bot);
    if (!ending || !isActive()) return;

    console.log('🎰 [任務] 任務結束，等待獎金與抽獎加碼入帳...');
    const endEmeralds = await waitForPayout(bot, isActive);
    if (!isActive()) return;

    reportResult(bot, ending.last, ending.baselineEmeralds, endEmeralds);
    notices.clear(`step-failed:${label}`);

    if (rule.storeAfter) {
        await storeAtBase(bot, isActive);
        return;
    }

    console.log(`🏠 [任務] 回家待命：${config.TASK_HOME_COMMAND}`);
    bot.chat(config.TASK_HOME_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, isActive);
}

/**
 * 規則有 storeAfter：回基地把任務拿到的東西存進倉儲箱，存完留在基地待命（不會開始挖土）。
 * 存倉失敗時 storage 模組會自己私訊主人。
 */
async function storeAtBase(bot, isActive) {
    console.log(`🏠 [任務] 回基地存倉：${config.WARP_BASE_COMMAND}`);
    bot.chat(config.WARP_BASE_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, isActive);
    if (!isActive()) return;

    const stored = await storeAllItemsToSignChest(bot, config.STORAGE_SIGN_KEYWORD, () => !isActive());
    if (!isActive()) return;
    console.log(stored ? '✅ [任務] 存倉完成，在基地待命' : '⚠️ [任務] 存倉沒有完成，在基地待命');
}

module.exports = { startTaskLoop, stopTaskLoop, isTaskLoopRunning, resetTaskNotices, TASK_CONFIG };
