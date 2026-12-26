// LAG 偵測：很多失敗（瞬移被拉回、箱子打不開、點了沒反應）都懷疑是 LAG，這裡留證據。
// 1. 伺服器 TPS：伺服器大約每秒送一次世界時間（遊戲刻數），用「遊戲刻數走了多少 ÷ 真實過了幾秒」估 TPS（正常 20）。
//    連續兩次檢查（約 1 分鐘）都低於 tpsWarn 印一行「伺服器變慢」，回到 tpsOk 以上再印「恢復」，中間不洗版。
//    換分流（/ts）、重生時世界時間會跳：跳了就重新算。
// 2. 本機程式卡頓：每秒排一次計時器，晚了超過 localWarnMs 就印一行（最多每分鐘一次），分辨是伺服器還是自己電腦卡。
const LAG_CONFIG = {
    checkMs: 30000,      // 多久算一次 TPS
    windowMs: 60000,     // 用最近多久的資料算
    minSpanMs: 20000,    // 資料至少涵蓋這麼久才算
    tpsWarn: 15,         // 低於這個算變慢
    tpsOk: 18,           // 回到這個以上算恢復
    slowChecks: 2,       // 連續幾次低於 tpsWarn 才印（約 1 分鐘）
    localTickMs: 1000,
    localWarnMs: 1000,   // 計時器晚了超過這麼久算本機卡頓
    localLogGapMs: 60000
};

/** 從（真實時間、遊戲刻數）的紀錄估 TPS；資料不夠回傳 null。 */
function estimateTps(samples, now = Date.now(), { windowMs = LAG_CONFIG.windowMs, minSpanMs = LAG_CONFIG.minSpanMs } = {}) {
    const recent = samples.filter((s) => now - s.at <= windowMs);
    if (recent.length < 2) return null;
    const first = recent[0];
    const last = recent[recent.length - 1];
    const span = last.at - first.at;
    if (span < minSpanMs) return null;
    return Math.max(0, Math.min(20, (last.age - first.age) / (span / 1000)));
}

let current = null; // 最近一次估的 TPS（給死亡記錄、卡住記錄附上）

/** 最近估到的伺服器 TPS（還沒有資料是 null）。 */
const currentTps = () => current;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{log?: Function, config?: object}} [options] 測試用
 * @returns {{remove: () => void, check: () => void}}
 */
function installLagMonitor(bot, { log = console.log, config = {} } = {}) {
    const cfg = { ...LAG_CONFIG, ...config };
    let samples = [];
    let slowCount = 0;
    let slowSince = null;
    let lastLocalLog = 0;

    const onTime = () => {
        const age = bot.time && bot.time.age;
        if (typeof age !== 'number' || !Number.isFinite(age)) return;
        const now = Date.now();
        const last = samples[samples.length - 1];
        // 世界時間倒退或一下跳太多（換分流、重生）：重新算
        if (last && (age < last.age || age - last.age > ((now - last.at) / 1000) * 40 + 200)) samples = [];
        samples.push({ at: now, age });
        samples = samples.filter((s) => now - s.at <= cfg.windowMs);
    };
    const onSpawn = () => { samples = []; };

    const check = () => {
        const tps = estimateTps(samples, Date.now(), cfg);
        if (tps === null) return;
        current = Math.round(tps * 10) / 10;
        if (tps < cfg.tpsWarn) {
            slowCount += 1;
            if (slowCount === cfg.slowChecks) {
                slowSince = Date.now();
                log(`🐌 [LAG] 伺服器變慢：TPS 約 ${current}（正常 20，最近 ${cfg.windowMs / 1000} 秒平均）`);
            }
        } else if (tps >= cfg.tpsOk) {
            if (slowSince !== null) log(`✅ [LAG] 伺服器恢復：TPS 約 ${current}（慢了約 ${Math.max(1, Math.round((Date.now() - slowSince) / 60000))} 分鐘）`);
            slowCount = 0;
            slowSince = null;
        }
    };

    let expected = Date.now() + cfg.localTickMs;
    const localTimer = setInterval(() => {
        const now = Date.now();
        const late = now - expected;
        expected = now + cfg.localTickMs;
        if (late > cfg.localWarnMs && now - lastLocalLog >= cfg.localLogGapMs) {
            lastLocalLog = now;
            log(`🐢 [LAG] 本機程式卡了 ${(late / 1000).toFixed(1)} 秒（電腦忙、或程式在做很重的事）`);
        }
    }, cfg.localTickMs);
    const checkTimer = setInterval(check, cfg.checkMs);
    if (typeof localTimer.unref === 'function') localTimer.unref();
    if (typeof checkTimer.unref === 'function') checkTimer.unref();
    bot.on('time', onTime);
    bot.on('spawn', onSpawn);
    return {
        check,
        remove: () => {
            clearInterval(localTimer);
            clearInterval(checkTimer);
            bot.removeListener('time', onTime);
            bot.removeListener('spawn', onSpawn);
        }
    };
}

module.exports = { installLagMonitor, estimateTps, currentTps, LAG_CONFIG };
