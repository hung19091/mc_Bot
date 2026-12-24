// 瞬移：在平地上沿直線一 tick 移動好幾格（不是走路），伺服器沒擋就比走路快很多。
// 有些伺服器的防作弊會擋（把 BOT 拉回原位），所以：
//   1. 預設關閉；先私訊 tptest 測試，伺服器沒把 BOT 拉回來，才到 config.js 把 SORT.BLINK 打開
//   2. 只在路線上沒有方塊擋、起點終點同一個高度、終點腳下是實心時才瞬移（不穿牆、不懸空）
//   3. 一被拉回去，這次開機就不再瞬移（改用走的），也印出來讓主人知道
const { Vec3 } = require('vec3');

const BLINK_CONFIG = {
    stepBlocks: 8,       // 每 tick 最多移動幾格（原版超過 10 格會被判定「移動太快」）
    minDistance: 3,      // 比這近就用走的
    settleTicks: 6,      // 到了之後等幾 tick，看伺服器有沒有拉回去
    sampleStep: 0.25,    // 檢查路線時每隔幾格看一次
    halfWidth: 0.3,      // 玩家身體半寬
    testDistance: 5      // tptest 移動幾格
};

const state = { rejected: false, lastResult: null };

const isSolid = (block) => Boolean(block) && block.boundingBox === 'block';
const fmt = (pos) => `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`;

/** 身體（0.6 寬、1.8 高）放在 feet 這個位置，會不會碰到方塊。 */
function bodyClear(bot, feet) {
    const w = BLINK_CONFIG.halfWidth - 0.01;
    for (const [dx, dz] of [[-w, -w], [-w, w], [w, -w], [w, w]]) {
        for (const dy of [0.01, 1, 1.79]) {
            if (isSolid(bot.blockAt(new Vec3(feet.x + dx, feet.y + dy, feet.z + dz).floored()))) return false;
        }
    }
    return true;
}

/** 從 from 到 to（腳的位置）能不能瞬移：同高度、整條路沒擋、終點腳下實心。不行回傳原因。 */
function blinkProblem(bot, from, to) {
    if (Math.abs(from.y - to.y) > 0.01) return '起點終點不同高度';
    if (!isSolid(bot.blockAt(to.offset(0, -0.5, 0).floored()))) return '終點腳下不是實心';
    const distance = from.distanceTo(to);
    for (let d = 0; d <= distance; d += BLINK_CONFIG.sampleStep) {
        const point = from.plus(to.minus(from).scaled(d / distance));
        if (!bodyClear(bot, point)) return `路上 ${fmt(point)} 有方塊擋著`;
    }
    return bodyClear(bot, to) ? null : '終點有方塊擋著';
}

const nextTick = (bot) => new Promise((resolve) => bot.once('physicsTick', resolve));

/**
 * 瞬移到 to（腳的位置）。成功回傳 { ok: true }；條件不符或被伺服器拉回回傳 { ok: false, reason }。
 * @param {import('mineflayer').Bot} bot
 * @param {Vec3} to
 */
async function blinkTo(bot, to) {
    const from = bot.entity.position.clone();
    const problem = blinkProblem(bot, from, to);
    if (problem) return { ok: false, reason: problem };
    let pulledBack = false;
    const onForcedMove = () => { pulledBack = true; };
    bot.on('forcedMove', onForcedMove);
    try {
        const steps = Math.max(1, Math.ceil(from.distanceTo(to) / BLINK_CONFIG.stepBlocks));
        for (let i = 1; i <= steps && !pulledBack; i++) {
            bot.entity.velocity.set(0, 0, 0);
            bot.entity.position = from.plus(to.minus(from).scaled(i / steps));
            await nextTick(bot);
        }
        for (let i = 0; i < BLINK_CONFIG.settleTicks && !pulledBack; i++) await nextTick(bot);
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
    }
    if (pulledBack || bot.entity.position.distanceTo(to) > 0.5) {
        state.rejected = true;
        return { ok: false, rejected: true, reason: `伺服器把 BOT 拉回去了（現在在 ${fmt(bot.entity.position)}）` };
    }
    return { ok: true };
}

/**
 * 能瞬移就瞬移到 cell（方塊座標，站在正中央）。沒開、太近、被拉回過、路線不行都回傳 false（呼叫端改用走的）。
 * @param {boolean} enabled config 的 SORT.BLINK
 */
async function tryBlink(bot, cell, enabled) {
    if (!enabled || state.rejected) return false;
    const to = new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5);
    if (bot.entity.position.distanceTo(to) < BLINK_CONFIG.minDistance || !bot.entity.onGround) return false;
    const result = await blinkTo(bot, to);
    if (result.rejected) console.log(`⚠️ [瞬移] ${result.reason}，這次開機改用走的`);
    return result.ok;
}

/**
 * tptest：往前後左右找一個 5 格內直線沒擋的地方瞬移過去，再瞬移回來，看伺服器擋不擋。
 * @returns {Promise<string>} 結果說明（回覆主人）
 */
async function testBlink(bot) {
    if (!bot.entity.onGround) return '❌ BOT 沒站在地上，站好再測';
    const start = bot.entity.position.clone();
    const origin = new Vec3(Math.floor(start.x) + 0.5, start.y, Math.floor(start.z) + 0.5);
    const tried = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const to = origin.offset(dx * BLINK_CONFIG.testDistance, 0, dz * BLINK_CONFIG.testDistance);
        const problem = blinkProblem(bot, start, to);
        if (problem) {
            tried.push(problem);
            continue;
        }
        state.rejected = false;
        const go = await blinkTo(bot, to);
        if (!go.ok) {
            state.lastResult = false;
            return `❌ 伺服器不准瞬移：${go.reason}。SORT.BLINK 保持關閉，倉儲區用衝刺走路`;
        }
        const back = await blinkTo(bot, start);
        state.lastResult = back.ok;
        return back.ok
            ? `✅ 瞬移測試成功：${fmt(start)} → ${fmt(to)} → 回原地，伺服器沒擋。可以到 config.local.js 加 SORT: { BLINK: true } 打開（之後被拉回會自動改用走的）`
            : `⚠️ 去程成功、回程被擋：${back.reason}。建議先不要開`;
    }
    return `❌ 附近找不到 ${BLINK_CONFIG.testDistance} 格直線沒擋的平地可以測（${[...new Set(tried)].join('、')}），換個空曠的地方再測`;
}

module.exports = { blinkTo, tryBlink, testBlink, blinkProblem, BLINK_CONFIG, blinkState: state };
