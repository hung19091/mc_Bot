// 飛行走位：伺服器准飛（例如在領地內有領地飛行）時，goto 直接飛到定點再落地，不用一路繞。
// 只用伺服器給的正常飛行：先告訴伺服器「開始飛」，照原版飛行的物理一 tick 一 tick 加速、受空氣阻力減速
// （伺服器的防作弊會用原版物理預測玩家下一步在哪，瞬間到全速會被拉回去），最快就是原版衝刺飛行。
// 路線全程檢查有沒有撞到方塊；伺服器收回飛行權限或把 BOT 拉回原位就立刻停下改用走的。
const { Vec3 } = require('vec3');
const { waitForCondition } = require('../core/utils');

const FLIGHT_CONFIG = {
    enabled: true,
    minDistance: 8,          // 比這近就用走的（起飛降落反而慢）
    sprint: true,            // 衝刺飛行：最快每 tick 1.09 格（每秒約 21.8 格）；不衝刺是 0.54 格
    arriveDistance: 0.05,    // 離航點這麼近、速度也夠慢，就算到了
    maxFlightTicks: 1200,    // 最多飛 60 秒
    maxClimb: 24,            // 最多飛到比起點、終點高這麼多的地方找直線航道
    sampleStep: 0.25,        // 檢查航道時每隔幾格看一次方塊
    landTimeoutMs: 5000,     // 關掉飛行後等落地
    confirmMs: 2000          // 落地後再看這麼久：伺服器有時過一會兒才把 BOT 拉回去（12/29 蒼白垂絲：飛到了、之後被拉回 11 格外，原地空剪 20 分鐘）
};

// player_abilities 封包的旗標
const FLAG_FLYING = 0x02;
const FLAG_ALLOW_FLYING = 0x04;
const PLAYER_HALF_WIDTH = 0.3;
const EDGE_MARGIN = 0.01; // 身體框內縮一點：貼著牆時邊緣剛好在牆面上，浮點誤差會把牆那一格也算進來
const PLAYER_HEIGHT = 1.8;

// 原版飛行物理（每 tick）：先加上按鍵的加速度、照速度移動，再乘上空氣阻力
const AIR_DRAG_HORIZONTAL = 0.91;
const AIR_DRAG_VERTICAL = 0.6;
const INPUT_SCALE = 0.98;          // 原版按前進鍵的輸入值
const DEFAULT_FLYING_SPEED = 0.05; // abilities 封包的 flyingSpeed，衝刺時加倍；上下是它的 3 倍

const flightState = new WeakMap(); // bot → { allowFlying, flyingSpeed }

/** 監聽伺服器送來的飛行權限（mineflayer 本身不記）。建立 bot 時呼叫一次。 */
function installFlightTracker(bot) {
    const state = { allowFlying: false, flyingSpeed: DEFAULT_FLYING_SPEED };
    flightState.set(bot, state);
    bot._client.on('abilities', (packet) => {
        const allow = Boolean(packet.flags & FLAG_ALLOW_FLYING);
        if (packet.flyingSpeed > 0) state.flyingSpeed = packet.flyingSpeed;
        if (allow !== state.allowFlying) console.log(allow ? '🕊️ [飛行] 伺服器允許飛行' : '🕊️ [飛行] 伺服器收回飛行權限');
        state.allowFlying = allow;
    });
}

function canFly(bot) {
    const state = flightState.get(bot);
    return FLIGHT_CONFIG.enabled && Boolean(state && state.allowFlying);
}

/**
 * 玩家站在 pos（腳的位置）時，身體佔到的方塊都是空的或水（沒載入的區塊算不能飛）。
 * 水可以穿過：有些站位本身就在水裡（例如撿物品的水道）；航道是「上升 → 水平 → 垂直降落」，只有最後降落會進水。
 */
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
                if (block.boundingBox !== 'empty' || block.name === 'lava') return false;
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

/**
 * 原版飛行物理的一個 tick：往 target 按鍵（夠近就放開讓它滑行停下），回傳這 tick 的位移和阻力後的新速度。
 * 放開按鍵後還會滑行「速度 ÷ (1 − 阻力)」這麼遠，所以剩下的距離小於這個就不再按。
 * @param {Vec3} velocity 上一 tick 阻力後的速度
 * @returns {{move: Vec3, velocity: Vec3}}
 */
function flightTick(position, velocity, target, flyingSpeed = DEFAULT_FLYING_SPEED, sprint = FLIGHT_CONFIG.sprint) {
    const delta = target.minus(position);
    let { x: vx, y: vy, z: vz } = velocity;

    const horizontal = Math.hypot(delta.x, delta.z);
    const speedH = Math.hypot(vx, vz);
    const glideH = speedH / (1 - AIR_DRAG_HORIZONTAL);
    if (horizontal > 1e-6 && horizontal > glideH) {
        const accel = INPUT_SCALE * flyingSpeed * (sprint ? 2 : 1);
        vx += (delta.x / horizontal) * accel;
        vz += (delta.z / horizontal) * accel;
    }

    const glideV = Math.abs(vy) / (1 - AIR_DRAG_VERTICAL);
    if (Math.abs(delta.y) > glideV && Math.abs(delta.y) > 1e-6) vy += Math.sign(delta.y) * flyingSpeed * 3;

    return {
        move: new Vec3(vx, vy, vz),
        velocity: new Vec3(vx * AIR_DRAG_HORIZONTAL, vy * AIR_DRAG_VERTICAL, vz * AIR_DRAG_HORIZONTAL)
    };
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
    let expected = bot.entity.position.clone();
    const onForcedMove = () => {
        const p = bot.entity.position;
        interrupted = `伺服器把 BOT 從 (${expected.x.toFixed(1)}, ${expected.y.toFixed(1)}, ${expected.z.toFixed(1)}) `
            + `拉回 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})（防作弊不接受這樣飛，或這裡不准飛）`;
    };
    bot.on('forcedMove', onForcedMove);
    bot.clearControlStates();
    if (FLIGHT_CONFIG.sprint) bot.setControlState('sprint', true); // 讓伺服器知道在衝刺
    const flyingSpeed = flightState.get(bot).flyingSpeed;
    const normalGravity = bot.physics.gravity;
    setFlying(bot, true);
    bot.physics.gravity = 0;
    let velocity = new Vec3(0, 0, 0);
    let ticks = 0;
    try {
        for (const point of waypoints) {
            while (bot.entity.position.distanceTo(point) > FLIGHT_CONFIG.arriveDistance || velocity.norm() > FLIGHT_CONFIG.arriveDistance) {
                if (!isActive()) return { ok: false, reason: '已停止' };
                if (interrupted) return { ok: false, reason: interrupted };
                if (!canFly(bot)) return { ok: false, reason: '飛到一半伺服器收回飛行權限' };
                if (++ticks > FLIGHT_CONFIG.maxFlightTicks) return { ok: false, reason: '飛太久還沒到' };
                const step = flightTick(bot.entity.position, velocity, point, flyingSpeed);
                const next = bot.entity.position.plus(step.move);
                if (!isSpaceClear(bot, next)) return { ok: false, reason: `前面會撞到方塊，停在 ${next.floored()}` };
                velocity = step.velocity;
                bot.entity.velocity.set(0, 0, 0); // 不讓 mineflayer 的物理再推一次
                bot.entity.position = next;
                expected = next;
                await new Promise((resolve) => bot.once('physicsTick', resolve));
            }
        }
        return { ok: true };
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
        bot.setControlState('sprint', false);
        bot.entity.velocity.set(0, 0, 0);
        bot.physics.gravity = normalGravity;
        setFlying(bot, false);
        await waitForCondition(() => bot.entity.onGround || bot.entity.isInWater, FLIGHT_CONFIG.landTimeoutMs); // 落在水裡不會「站在地上」
    }
}

module.exports = { installFlightTracker, canFly, flyTo, planFlight, isSpaceClear, flightTick, FLIGHT_CONFIG };
