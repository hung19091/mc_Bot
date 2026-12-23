// 任務收尾：等進度滿 → 等獎金與抽獎加碼入帳 → 私訊主人賺了多少。
const { notifyMaster } = require('../core/utils');
const { logWindow } = require('../core/windowText');
const { isSameTask, describeTask } = require('./taskInfo');
const { TASK_CONFIG, pause, readTask } = require('./shared');

// 抽獎期間出現這些字的訊息，代表還在發獎，延後判定
const PAYOUT_ACTIVITY_PATTERN = /抽|獎|加碼/;

/**
 * 等到進度滿，或側邊欄換成別的任務／尚無任務。
 * @returns {Promise<{last: object, baselineEmeralds: number|null}|null>}
 *   last：任務結束前最後一次看到的資訊；
 *   baselineEmeralds：進度還沒滿時最後看到的餘額（本金可能和進度滿同時入帳，所以不用 last 的餘額）；
 *   被停止時回傳 null
 */
async function waitForTaskEnd(bot, startInfo, isActive) {
    let last = startInfo;
    let baselineEmeralds = startInfo.emeralds;
    console.log(`⏳ [任務] 等待完成：${describeTask(startInfo)}`);

    while (isActive()) {
        const info = readTask(bot);
        if (info && info.status === 'active' && isSameTask(info, startInfo)) {
            if (info.progress !== last.progress) {
                console.log(`📈 [任務] 進度 ${info.progress} / ${info.total}`);
            }
            last = info;
            if (info.total && info.progress >= info.total) return { last, baselineEmeralds };
            if (info.emeralds !== null) baselineEmeralds = info.emeralds;
        } else if (info && info.status !== 'unknown' && info.status !== 'loading') {
            // 讀取中（換分流）不算結束，等它讀完
            return { last, baselineEmeralds };
        }
        await pause(TASK_CONFIG.progressPollMs, isActive);
    }
    return null;
}

/**
 * 等綠寶石餘額和抽獎訊息都安靜下來，回傳最後的餘額。
 * 期間把聊天裡的抽獎訊息、標題、開啟的視窗印出來，方便之後確認抽獎格式。
 */
async function waitForPayout(bot, isActive) {
    const { minMs, quietMs, maxMs } = TASK_CONFIG.payout;
    const startedAt = Date.now();
    let lastActivityAt = startedAt;
    let lastEmeralds = readTask(bot)?.emeralds ?? null;

    const onMessage = (message) => {
        if (PAYOUT_ACTIVITY_PATTERN.test(message)) lastActivityAt = Date.now();
    };
    const onTitle = (text, type) => {
        console.log(`🎰 [抽獎] 標題(${type})：${text}`);
        lastActivityAt = Date.now();
    };
    const onWindowOpen = (window) => {
        logWindow(bot, window, '抽獎');
        lastActivityAt = Date.now();
    };
    bot.on('messagestr', onMessage);
    bot.on('title', onTitle);
    bot.on('windowOpen', onWindowOpen);

    try {
        while (isActive()) {
            const now = Date.now();
            const emeralds = readTask(bot)?.emeralds ?? null;
            if (emeralds !== null && emeralds !== lastEmeralds) {
                console.log(`💰 [任務] 綠寶石餘額 ${lastEmeralds?.toLocaleString() ?? '?'} → ${emeralds.toLocaleString()}`);
                lastEmeralds = emeralds;
                lastActivityAt = now;
            }
            const elapsed = now - startedAt;
            if (elapsed >= maxMs) break;
            if (elapsed >= minMs && now - lastActivityAt >= quietMs) break;
            await pause(1000, isActive);
        }
    } finally {
        bot.removeListener('messagestr', onMessage);
        bot.removeListener('title', onTitle);
        bot.removeListener('windowOpen', onWindowOpen);
    }
    return lastEmeralds;
}

/** 組出要私訊主人的回報文字；拆成純函式方便測試。 */
function describeResult(lastInfo, startEmeralds, endEmeralds) {
    const name = lastInfo.taskName;
    if (startEmeralds === null || endEmeralds === null) {
        return `任務 ${name} 結束了，但讀不到綠寶石餘額，無法計算收入。`;
    }

    const earned = endEmeralds - startEmeralds;
    if (earned <= 0) {
        return `任務 ${name} 結束了，但綠寶石沒有增加（可能逾期或被跳過）。`;
    }

    const reward = lastInfo.reward;
    const detail = reward && earned >= reward
        ? `（本金 ${reward.toLocaleString()}＋加碼 ${(earned - reward).toLocaleString()}）`
        : '';
    return `✅ 任務 ${name} 完成，綠寶石 +${earned.toLocaleString()}${detail}，餘額 ${endEmeralds.toLocaleString()}。`;
}

function reportResult(bot, lastInfo, startEmeralds, endEmeralds) {
    // 不管主動私訊開不開，都記一行收入，控制台的收入統計從 logs 讀這行
    const earned = startEmeralds !== null && endEmeralds !== null ? endEmeralds - startEmeralds : null;
    if (earned !== null && earned > 0) {
        const reward = lastInfo.reward && earned >= lastInfo.reward ? ` 本金 ${lastInfo.reward} 加碼 ${earned - lastInfo.reward}` : '';
        console.log(`💵 [收入] ${lastInfo.taskName} +${earned}${reward} 餘額 ${endEmeralds}`);
    }
    notifyMaster(bot, describeResult(lastInfo, startEmeralds, endEmeralds));
}

module.exports = { waitForTaskEnd, waitForPayout, reportResult, describeResult };
