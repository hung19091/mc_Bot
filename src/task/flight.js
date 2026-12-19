// 飛行走位：伺服器准飛（例如在領地內有領地飛行）時，goto 直接飛到定點再落地，不用一路繞。
// 只用伺服器給的正常飛行：先告訴伺服器「開始飛」，速度不超過原版衝刺飛行，
// 路線全程檢查有沒有撞到方塊；伺服器收回飛行權限或把 BOT 拉回原位就立刻停下改用走的。
const { Vec3 } = require('vec3');
const { waitForCondition } = require('../core/utils');

const FLIGHT_CONFIG = {
    enabled: true,
    minDistance: 8,          // 比這近就用走的（起飛降落反而慢）
    speed: 1.0,              // 每 tick 水平飛幾格（1.0 = 每秒 20 格，原版衝刺飛行約 21.6，再快伺服器會判定移動異常）
    verticalSpeed: 0.375,    // 每 tick 上升下降幾格（原版飛行按空白鍵的速度）
    maxClimb: 24,            // 最多飛到比起點、終點高這麼多的地方找直線航道
    sampleStep: 0.25,        // 檢查航道時每隔幾格看一次方塊
    landTimeoutMs: 5000      // 關掉飛行後等落地
};

// player_abilities 封包的旗標
const FLAG_FLYING = 0x02;
const FLAG_ALLOW_FLYING = 0x04;
const PLAYER_HALF_WIDTH = 0.3;
const EDGE_MARGIN = 0.01; // 身體框內縮一點：貼著牆時邊緣剛好在牆面上，浮點誤差會把牆那一格也算進來
const PLAYER_HEIGHT = 1.8;

const flightState = new WeakMap(); // bot → { allowFlying }

/** 監聽伺服器送來的飛行權限（mineflayer 本身不記）。建立 bot 時呼叫一次。 */
function installFlightTracker(bot) {
    const state = { allowFlying: false };
    flightState.set(bot, state);
    bot._client.on('abilities', (packet) => {
        const allow = Boolean(packet.flags & FLAG_ALLOW_FLYING);
        if (allow !== state.allowFlying) console.log(allow ? '🕊️ [飛行] 伺服器允許飛行' : '🕊️ [飛行] 伺服器收回飛行權限');
        state.allowFlying = allow;
    });
}

function canFly(bot) {
    const state = flightState.get(bot);
    return FLIGHT_CONFIG.enabled && Boolean(state && state.allowFlying);
}

/** 玩家站在 pos（腳的位置）時，身體佔到的方塊都是空的（沒載入的區塊算不能飛）。 */
function isSpaceClear(bot, pos) {
    const half = PLAYER_HALF_WIDTH - EDGE_MARGIN;
    const minX = Math.floor(pos.x - half);
    const maxX = Math.floor(pos.x + half);
    const minZ = Math.floor(pos.z - half);
    const maxZ = Math.floor(pos.z + half);
    const minY = Math.floor(pos.y + EDGE_MARGIN);
    const maxY = Math.floor(pos.y + PLAYER_HEIGHT - EDGE_MARGIN);
    for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
            for (let z = minZ; z <= maxZ; z++) {
                const block = bot.blockAt(new Vec3(x, y, z));
                if (!block) return false;
                if (block.boundingBox !== 'empty' || block.name === 'lava' || block.name === 'water') return false;
            }
        }
    }
    return true;
}

/** from 到 to 的直線上，每隔 sampleStep 格檢查一次身體會不會撞到方塊。 */
function isSegmentClear(bot, from, to) {
    const distance = from.distanceTo(to);
    const steps = Math.max(1, Math.ceil(distance / FLIGHT_CONFIG.sampleStep));
    for (let i = 0; i <= steps; i++) {
        if (!isSpaceClear(bot, from.plus(to.minus(from).scaled(i / steps)))) return false;
    }
    return true;
}

/**
 * 找一條「垂直上升 → 水平直飛 → 垂直降落」的航道：從起點、終點較高的那個高度開始，往上一格一格試。
 * @returns {Vec3[]|null} 依序要飛到的點（不含起點），找不到回傳 null
 */
function planFlight(bot, from, to) {
    const base = Math.ceil(Math.max(from.y, to.y));
    for (let cruiseY = base; cruiseY <= base + FLIGHT_CONFIG.maxClimb; cruiseY++) {
        const up = new Vec3(from.x, cruiseY, from.z);
        const over = new Vec3(to.x, cruiseY, to.z);
        if (!isSegmentClear(bot, from, up)) return null; // 頭頂被擋住，再往上也一樣
        if (isSegmentClear(bot, up, over) && isSegmentClear(bot, over, to)) {
            // 去掉跟前一點重疊的點（例如起點本來就在航道高度，就不用先上升）
            const points = [];
            let previous = from;
            for (const point of [up, over, to]) {
                if (point.distanceTo(previous) > 0.01) points.push(point);
                previous = point;
            }
            return points;
        }
    }
    return null;
}

/** 這一 tick 往 target 移動多少：水平、垂直分開限速。 */
function stepToward(position, target) {
    const delta = target.minus(position);
    const horizontal = Math.hypot(delta.x, delta.z);
    const scale = horizontal > FLIGHT_CONFIG.speed ? FLIGHT_CONFIG.speed / horizontal : 1;
    const dy = Math.max(-FLIGHT_CONFIG.verticalSpeed, Math.min(FLIGHT_CONFIG.verticalSpeed, delta.y));
    return new Vec3(delta.x * scale, dy, delta.z * scale);
}

function setFlying(bot, flying) {
    bot._client.write('abilities', { flags: flying ? FLAG_FLYING : 0 });
}

/**
 * 飛到 target（腳的位置）再落地。
 * @returns {Promise<{ok: boolean, reason?: string}>} 沒飛成功時 BOT 會停在原地或半路落地，呼叫端改用走的
 */
async function flyTo(bot, target, isActive) {
    if (!canFly(bot)) return { ok: false, reason: '伺服器沒有開放飛行' };
    const from = bot.entity.position.clone();
    const waypoints = planFlight(bot, from, target);
    if (!waypoints) return { ok: false, reason: '找不到沒有障礙的航道' };

    let interrupted = null;
    const onForcedMove = () => { interrupted = '伺服器把 BOT 拉回原位（可能不准在這裡飛）'; };
    bot.on('forcedMove', onForcedMove);
    bot.clearControlStates();
    const normalGravity = bot.physics.gravity;
    setFlying(bot, true);
    bot.physics.gravity = 0;
    try {
        for (const point of waypoints) {
            while (bot.entity.position.distanceTo(point) > 0.01) {
                if (!isActive()) return { ok: false, reason: '已停止' };
                if (interrupted) return { ok: false, reason: interrupted };
                if (!canFly(bot)) return { ok: false, reason: '飛到一半伺服器收回飛行權限' };
                bot.entity.velocity.set(0, 0, 0);
                bot.entity.position = bot.entity.position.plus(stepToward(bot.entity.position, point));
                await new Promise((resolve) => bot.once('physicsTick', resolve));
            }
        }
        return { ok: true };
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
        bot.entity.velocity.set(0, 0, 0);
        bot.physics.gravity = normalGravity;
        setFlying(bot, false);
        await waitForCondition(() => bot.entity.onGround, FLIGHT_CONFIG.landTimeoutMs);
    }
}

module.exports = { installFlightTracker, canFly, flyTo, planFlight, isSpaceClear, stepToward, FLIGHT_CONFIG };
