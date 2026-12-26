// 每日摘要（logs/每日摘要.txt，一天一行）：從那天的記錄檔（logs/日期.txt）數出任務、收入、死亡、斷線、存倉、LAG…，
// 看整體趨勢（例如某次修改之後卡住有沒有變少）。
// 啟動時把還沒摘要過的舊日子補上；之後每天過午夜一分鐘摘要前一天。兩個 BOT 各自摘要自己的記錄資料夾。
const fs = require('fs');
const path = require('path');
const { LOG_CONFIG, logFileName } = require('./logFile');

const SUMMARY_FILE = '每日摘要.txt';
const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.txt$/;

/** 數一天的記錄檔內容。 */
function summarizeText(text) {
    const count = (pattern) => (text.match(pattern) || []).length;
    let income = 0;
    let done = 0;
    for (const m of text.matchAll(/💵 \[收入\] .*? \+(\d+)/g)) {
        done += 1;
        income += Number(m[1]);
    }
    return {
        started: count(/📋 \[任務\] 開始執行/g),
        done,
        income,
        skipped: count(/⏭️ \[任務\]/g),
        stuck: count(/🧊 \[任務\] .*(判定卡住|做不下去)/g),
        // 新的死亡記錄每次死亡印一行「💀 [死亡] BOT 死了」；以前的記錄檔只有任務模式那行
        deaths: count(/💀 \[死亡\] BOT 死了/g) || count(/💀 \[任務\] BOT 死亡/g),
        disconnects: count(/🔌 \[斷線\]/g),
        storeTrips: count(/✅ \[分類\] 存好/g),
        storeProblems: count(/📝 \[分類\] 狀況記在分類錯誤日誌/g),
        pulls: count(/⚠️ \[瞬移\].*拉回/g),
        serverSlow: count(/🐌 \[LAG\] 伺服器變慢/g),
        localSlow: count(/🐢 \[LAG\] 本機程式卡了/g),
        crashes: count(/💥 程式崩潰/g)
    };
}

/** 摘要的一行：2026-12-26｜任務完成 32（開始 40、跳過 5、卡住 2）｜收入 +251,392｜… */
function summaryLine(date, s) {
    const parts = [
        `任務完成 ${s.done}（開始 ${s.started}、跳過 ${s.skipped}、卡住 ${s.stuck}）`,
        `收入 +${s.income.toLocaleString('en-US')}`,
        `死亡 ${s.deaths}`,
        `斷線 ${s.disconnects}`,
        `存倉 ${s.storeTrips} 趟（有狀況 ${s.storeProblems}）`,
        `瞬移被拉回 ${s.pulls}`,
        `伺服器變慢 ${s.serverSlow} 次、本機卡頓 ${s.localSlow} 次`
    ];
    if (s.crashes > 0) parts.push(`程式崩潰 ${s.crashes}`);
    return `${date}｜${parts.join('｜')}`;
}

/**
 * 把 dir 裡今天以前、還沒摘要過的記錄檔補進每日摘要。回傳補了哪幾天。
 * @param {{dir?: string, today?: string}} [options]
 */
function summarizePastDays({ dir = LOG_CONFIG.dir, today = logFileName().replace('.txt', '') } = {}) {
    let files;
    try {
        files = fs.readdirSync(dir);
    } catch {
        return [];
    }
    const summaryPath = path.join(dir, SUMMARY_FILE);
    const done = new Set();
    try {
        for (const line of fs.readFileSync(summaryPath, 'utf8').split(/\r?\n/)) {
            const m = line.match(/^(\d{4}-\d{2}-\d{2})｜/);
            if (m) done.add(m[1]);
        }
    } catch {
        // 還沒有摘要檔
    }
    const added = [];
    for (const name of files.sort()) {
        const m = name.match(DATE_FILE);
        if (!m || m[1] >= today || done.has(m[1])) continue;
        try {
            const line = summaryLine(m[1], summarizeText(fs.readFileSync(path.join(dir, name), 'utf8')));
            fs.appendFileSync(summaryPath, `${line}\n`, 'utf8');
            added.push(m[1]);
        } catch (err) {
            console.log(`⚠️ [每日摘要] ${name} 摘要失敗：${err.message}`);
        }
    }
    return added;
}

/** 啟動時補摘要，之後每天過午夜一分鐘再補一次（只裝一次）。 */
let scheduled = false;
function scheduleDailySummary() {
    if (scheduled) return;
    scheduled = true;
    const run = () => {
        const added = summarizePastDays();
        if (added.length > 0) console.log(`📊 [每日摘要] 已寫入 ${added.join('、')} 的摘要（${path.join(LOG_CONFIG.dir, SUMMARY_FILE)}）`);
    };
    const next = () => {
        const now = new Date();
        const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 1, 0);
        const timer = setTimeout(() => {
            run();
            next();
        }, midnight - now);
        if (typeof timer.unref === 'function') timer.unref();
    };
    run();
    next();
}

module.exports = { summarizeText, summaryLine, summarizePastDays, scheduleDailySummary, SUMMARY_FILE };
