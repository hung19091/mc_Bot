// 每日任務額度：廢土每天最多解 TASK_DAILY.LIMIT 個任務（120），鑽石時段（約 22:00 起，側邊欄獎勵後面寫「鑽石時段加成中」）
// 獎勵最多，RESERVE > 0 時解到 LIMIT - RESERVE 個就先不接，最後 RESERVE 個留到鑽石時段再解。
// 預設 RESERVE 0：2026-12-27 看到伺服器約 21:30 重置任務數，重置後一開始就是鑽石時段，結尾不用保留。
//
// 今天解了幾個：數今天的記錄檔（logs/日期.txt）裡「💵 [收入]」那幾行，每個任務結束領到獎金會記一行。
// 重開 BOT 也接得上；過了午夜換新的記錄檔，自然從 0 開始。主人用同一個帳號手動解的、/qskip 跳過的不會算進去。
const fs = require('fs');
const path = require('path');
const config = require('../../config');
const { LOG_CONFIG, logFileName } = require('../core/logFile');

const DEFAULTS = { LIMIT: 120, RESERVE: 0, DIAMOND_START: '22:00' };
// 側邊欄看到「鑽石時段加成中」之後，這麼久內都當作還在鑽石時段（停下不接任務時看不到獎勵那行）
const DIAMOND_SEEN_MS = 60 * 60 * 1000;
const DONE_PATTERN = /💵 \[收入\]/;

function settings() {
    return { ...DEFAULTS, ...(config.TASK_DAILY || {}) };
}

/** 「22:00」→ 從午夜算起的分鐘數；寫錯回傳 null。 */
function parseClockMinutes(text) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * 現在算不算鑽石時段：本機時間過了 start（到午夜為止），或最近 DIAMOND_SEEN_MS 內在側邊欄看過提示。
 * @param {Date} now
 * @param {string} start 例如 '22:00'
 * @param {number} [seenAt] 上次在側邊欄看到「鑽石時段」的時間（毫秒）
 */
function isDiamondTime(now, start, seenAt = 0) {
    if (seenAt && now.getTime() - seenAt < DIAMOND_SEEN_MS) return true;
    const from = parseClockMinutes(start);
    return from !== null && now.getHours() * 60 + now.getMinutes() >= from;
}

/**
 * 接不接任務。純函式。
 * @returns {{take: boolean, reason?: string}} take false 時 reason 是給人看的說明
 */
function quotaDecision({ done, limit, reserve, diamond, start }) {
    const hold = Math.max(0, limit - reserve);
    if (reserve <= 0 || diamond || done < hold) return { take: true };
    return { take: false, reason: `今天已完成 ${done} 個任務（上限 ${limit}），剩下 ${Math.max(0, limit - done)} 個留給鑽石時段，${start} 後再接` };
}

// 記錄檔很大，大小沒變就不重數
const cache = { file: null, size: -1, count: 0 };

/** 今天的記錄檔裡完成了幾個任務。讀不到（還沒有檔案）算 0。 */
function countDoneToday({ dir = LOG_CONFIG.dir, now = new Date() } = {}) {
    const file = path.join(dir, logFileName(now));
    let size;
    try {
        size = fs.statSync(file).size;
    } catch (err) {
        return 0;
    }
    if (cache.file === file && cache.size === size) return cache.count;
    const count = fs.readFileSync(file, 'utf8').split('\n').filter((line) => DONE_PATTERN.test(line)).length;
    Object.assign(cache, { file, size, count });
    return count;
}

/**
 * 現在要不要接任務（主迴圈接任務前問）。
 * @param {{diamondSeenAt?: number, now?: Date, dir?: string}} [options]
 */
function checkQuota({ diamondSeenAt = 0, now = new Date(), dir } = {}) {
    const s = settings();
    const done = countDoneToday({ dir, now });
    const diamond = isDiamondTime(now, s.DIAMOND_START, diamondSeenAt);
    return { done, ...quotaDecision({ done, limit: s.LIMIT, reserve: s.RESERVE, diamond, start: s.DIAMOND_START }) };
}

module.exports = { parseClockMinutes, isDiamondTime, quotaDecision, countDoneToday, checkQuota, DIAMOND_SEEN_MS };
