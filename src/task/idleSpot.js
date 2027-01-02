// 閒置任務：沒事做的時候不在基地等，切到這個帳號的 idleSpot.shard 分流、傳送 idleSpot.command 待機
// （config.local.js 的 BOTS 各帳號自己寫，例如 HIRO_NAGA：37 分流 /homes tower；沒寫的帳號照舊在基地等），
// 例如讓刷怪塔一直有玩家在附近（區塊才會載入、怪才會生）。新任務來了再回基地接。
//
// 觸發：
//   - 任務模式：沒任務可做（冷卻中、不能接、達到上限、保留額度、卡住跳不掉、原地等待的任務、沒設定的任務…）→ 去待機點；
//     有任務可接或有任務要做 → 先回基地（TASK_HOME_COMMAND）再接、再做
//   - 沒開任務模式時，其他工作做完（sortqueue、sortcheck、倉庫拿、storage、fetch、make）→ 去待機點
//   - 建築全部蓋完 → 照舊回基地、60 秒後開任務模式 → 沒任務就由任務模式去待機點
//   主人 stop、bp test 驗收、wp、throw、試跑結束不去（主人要 BOT 停在那裡）
//
// 已經在待機點（傳送到了、之後沒離開 leaveRadius 格）就不再傳送；傳送失敗 retryMs 內不再試，不會一直洗指令。
const config = require('../../config');
const home = require('./home');   // 用 home.warpHome、shard.ensureShard 呼叫，測試才換得掉
const shard = require('../core/shard');
const { positionText } = require('./shared');

const IDLE_CONFIG = {
    leaveRadius: 32 // 離開傳送到的位置這麼遠（死掉、被傳走）就不算在待機點
};

const state = {
    spot: null,        // { pos, dimension }：這次傳送到的位置；null 代表不在待機點
    failedAt: 0,       // 上次傳送失敗的時間
    going: false       // 正在前往（避免兩個地方同時觸發）
};

/**
 * 這個帳號的待機點：config.local.js 的 BOTS 裡自己那一項的 idleSpot（{ shard, command }），加上 IDLE_SPOT 的共用設定。
 * 沒寫 idleSpot（或寫 false）的帳號沒有閒置任務，照舊在基地待命（不會去試別的帳號的 home）。
 * IDLE_SPOT.enabled: false 就全部關掉。
 * @returns {{shard?: number, command?: string, retryMs?: number}|null}
 */
function settings(bot) {
    const common = config.IDLE_SPOT || {};
    if (common.enabled === false) return null;
    const name = String((bot && bot.username) || '').toLowerCase();
    const entry = (Array.isArray(config.BOTS) ? config.BOTS : []).find((b) => b && typeof b === 'object' && String(b.username || '').toLowerCase() === name);
    const own = entry && entry.idleSpot;
    if (!own || typeof own !== 'object' || !own.command) return null;
    return { retryMs: common.retryMs, ...own };
}

function isEnabled(bot) {
    return Boolean(settings(bot));
}

/** 現在是不是在待機點：傳送到了，而且沒離開太遠、沒換維度。 */
function isAtIdleSpot(bot) {
    if (!state.spot || !bot || !bot.entity) return false;
    const dimension = bot.game && bot.game.dimension;
    if (state.spot.dimension && dimension && state.spot.dimension !== dimension) return false;
    return bot.entity.position.distanceTo(state.spot.pos) <= IDLE_CONFIG.leaveRadius;
}

/**
 * 去待機點：切分流 → 傳送。已經在了、關掉了、剛失敗過就不去。
 * @param {string} reason 為什麼閒著（印在 LOG）
 * @returns {Promise<boolean>} 現在在待機點
 */
async function goIdle(bot, isActive, reason = '') {
    if (!bot || !bot.entity) return false;
    const s = settings(bot);
    if (!s) return false;
    if (isAtIdleSpot(bot)) return true;
    if (state.going) return false;
    if (state.failedAt && Date.now() - state.failedAt < (s.retryMs || 0)) return false;
    state.going = true;
    try {
        console.log(`💤 [閒置] 沒事做${reason ? `（${reason}）` : ''}，去待機點：${s.shard ? `${s.shard} 分流 ` : ''}${s.command}`);
        if (s.shard) {
            const switched = await shard.ensureShard(bot, s.shard, isActive, { label: '閒置' });
            if (!isActive()) return false;
            if (!switched.ok) return fail(`${switched.reason}`, s.retryMs);
        }
        const arrived = await home.warpHome(bot, isActive, { command: s.command, label: '閒置：去待機點' });
        if (!isActive()) return false;
        if (!arrived) return fail(`送了 ${s.command} 沒到（這個帳號有沒有設 home？）`, s.retryMs);
        state.spot = { pos: bot.entity.position.clone(), dimension: bot.game && bot.game.dimension };
        state.failedAt = 0;
        console.log(`💤 [閒置] 在待機點 ${positionText(bot)} 待機，等新任務`);
        return true;
    } finally {
        state.going = false;
    }
}

function fail(reason, retryMs = 0) {
    state.failedAt = Date.now();
    state.spot = null;
    const minutes = Math.round(retryMs / 60000);
    console.log(`⚠️ [閒置] 去不了待機點：${reason}，${minutes} 分鐘內不再試，先原地待機`);
    return false;
}

/**
 * 要開始做事了：在待機點的話先回基地（TASK_HOME_COMMAND）。不在待機點就不動。
 * @returns {Promise<boolean>} 有回基地
 */
async function leaveIdle(bot, isActive, why = '有任務了') {
    if (!state.spot) return false;
    const wasThere = isAtIdleSpot(bot);
    state.spot = null;
    if (!wasThere) return false;
    console.log(`🏠 [閒置] ${why}，從待機點回基地`);
    await home.warpHome(bot, isActive, { command: config.TASK_HOME_COMMAND || config.WARP_BASE_COMMAND, label: `${why}，回基地` });
    return true;
}

/** 別的工作把 BOT 帶走了（不經過 leaveIdle）：忘掉待機點，下次閒著再去。 */
function forgetIdleSpot() {
    state.spot = null;
}

module.exports = { IDLE_CONFIG, goIdle, leaveIdle, isAtIdleSpot, forgetIdleSpot, isEnabled, _state: state };
