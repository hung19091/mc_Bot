// 建築用的飛行：飛到要放方塊的位置（優先正上方）浮著放，放完就關掉飛行落地。伺服器的飛行有時間限制（1800 秒），
// 能不飛就不飛；飛行時間用完（伺服器收回飛行權限）就改用走的。
// 飛的方式跟任務模式的 flight.js 一樣（照原版飛行物理一 tick 一 tick 移動），航道規劃和撞牆檢查直接用它的；
// 這裡另外寫「懸停」，不改 flight.js，任務模式不受影響。
const { Vec3 } = require('vec3');
const { goals: { Goal } } = require('mineflayer-pathfinder');
const { canFly, planFlight, isSpaceClear, flightTick } = require('../task/flight');
const { planAndWalk } = require('../task/movement');
const { waitForCondition } = require('../core/utils');

const HOVER_CONFIG = {
    reach: 4.3,            // 眼睛到方塊中心最遠這麼遠才放（原版生存約 4.5，留一點餘裕）
    searchRadius: 3,       // 找懸停點時，以目標為中心往外找幾格
    maxPlanTries: 12,      // 最多試幾個懸停點的航道
    maxFlyTries: 3,        // 飛到一半被擋住，換下一個懸停點再飛，最多試幾個
    routeHalfWidth: 0.4,   // 挑航道時把身體當成這麼寬（實際 0.3）：實際飛行會偏幾公分，貼著方塊邊緣的航道會撞上
    routeSampleStep: 0.2,
    arriveDistance: 0.05,
    maxTicks: 1200,
    landTimeoutMs: 5000
};

const FLAG_FLYING = 0x02;
const EYE_HEIGHT = 1.62;
const HALF_WIDTH = 0.3;
const HEIGHT = 1.8;

const hoverState = new WeakMap(); // bot → { gravity }

function setFlying(bot, flying) {
    bot._client.write('abilities', { flags: flying ? FLAG_FLYING : 0 });
}

/** 開始懸停：告訴伺服器在飛，關掉重力。伺服器不准飛時回傳 false。 */
function beginHover(bot) {
    if (!canFly(bot)) return false;
    if (!hoverState.has(bot)) hoverState.set(bot, { gravity: bot.physics.gravity, since: Date.now() });
    setFlying(bot, true);
    bot.physics.gravity = 0;
    bot.entity.velocity.set(0, 0, 0);
    return true;
}

/** 結束懸停：恢復重力、落地。 */
async function endHover(bot) {
    const saved = hoverState.get(bot);
    if (!saved) return;
    hoverState.delete(bot);
    bot.physics.gravity = saved.gravity;
    try { setFlying(bot, false); } catch (e) { }
    await waitForCondition(() => !bot.entity || bot.entity.onGround || bot.entity.isInWater, HOVER_CONFIG.landTimeoutMs);
    const seconds = ((Date.now() - saved.since) / 1000).toFixed(1);
    console.log(`🕊️ [建築] 落地，這趟飛了 ${seconds} 秒${bot.entity ? `，站在 ${bot.entity.position.floored()}` : ''}`);
}

/** 尋路目標：站在一格上時手搆得到 cell、身體又不擋住它（懸空的格子也算，不需要旁邊有方塊）。 */
class GoalReachCell extends Goal {
    constructor(cell) {
        super();
        this.cell = cell;
    }

    heuristic(node) {
        return Math.max(0, Math.hypot(node.x - this.cell.x, node.z - this.cell.z) + Math.abs(node.y - this.cell.y) - 3);
    }

    isEnd(node) {
        return canReachFrom(new Vec3(node.x + 0.5, node.y, node.z + 0.5), this.cell);
    }
}

/**
 * 讓 cell 進入手搆得到的範圍：站著就搆得到就不動；不然起飛飛過去（浮在空中，要自己 endHover 落地）；
 * 伺服器不准飛（例如飛行時間用完）或飛不過去，就改用走的。
 * @returns {Promise<{ok: boolean, flying: boolean, reason?: string}>}
 */
async function getWithinReach(bot, cell, isActive) {
    if (canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false };
    let flyReason = '伺服器現在不准飛';
    if (beginHover(bot)) {
        const move = await hoverNear(bot, cell, isActive);
        if (move.ok) return { ok: true, flying: true };
        await endHover(bot);
        flyReason = move.reason;
        if (!isActive()) return { ok: false, flying: false, reason: '已停止' };
        if (canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false };
    }
    const walk = await planAndWalk(bot, new GoalReachCell(cell), isActive);
    if (walk.ok && canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false, walked: true };
    return { ok: false, flying: false, reason: `飛不過去（${flyReason}），走也走不到（${walk.reason || '走完還是搆不到'}）` };
}

/** 站在 feet（腳的位置）時身體會不會擋住 cell 那一格（擋住就放不下方塊）。 */
function bodyOverlapsCell(feet, cell) {
    return feet.x + HALF_WIDTH > cell.x && feet.x - HALF_WIDTH < cell.x + 1
        && feet.y + HEIGHT > cell.y && feet.y < cell.y + 1
        && feet.z + HALF_WIDTH > cell.z && feet.z - HALF_WIDTH < cell.z + 1;
}

/** 站在 feet 時手搆得到 cell（而且身體沒擋住它）。 */
function canReachFrom(feet, cell) {
    const eye = feet.offset(0, EYE_HEIGHT, 0);
    return eye.distanceTo(cell.offset(0.5, 0.5, 0.5)) <= HOVER_CONFIG.reach && !bodyOverlapsCell(feet, cell);
}

/** 身體在 feet 時碰到的第一個實心方塊（用 halfWidth 當身體半寬），沒碰到回傳 null。 */
function findBlocking(bot, feet, halfWidth = HALF_WIDTH - 0.01) {
    for (let x = Math.floor(feet.x - halfWidth); x <= Math.floor(feet.x + halfWidth); x++) {
        for (let y = Math.floor(feet.y + 0.01); y <= Math.floor(feet.y + HEIGHT - 0.01); y++) {
            for (let z = Math.floor(feet.z - halfWidth); z <= Math.floor(feet.z + halfWidth); z++) {
                const block = bot.blockAt(new Vec3(x, y, z));
                if (!block) return { name: '沒載入', pos: new Vec3(x, y, z) };
                if (block.boundingBox !== 'empty' || block.name === 'lava') return { name: block.name, pos: block.position };
            }
        }
    }
    return null;
}

/**
 * 航道（起點之後）用比較寬的身體檢查一次，留餘裕。起點本身不檢查：BOT 可能剛好站在窄縫裡，起飛後就離開了。
 */
function isRouteRoomy(bot, from, route) {
    let previous = from;
    for (const point of route) {
        const distance = previous.distanceTo(point);
        const steps = Math.max(1, Math.ceil(distance / HOVER_CONFIG.routeSampleStep));
        for (let i = 1; i <= steps; i++) {
            const pos = previous.plus(point.minus(previous).scaled(i / steps));
            if (pos.distanceTo(from) < 0.6) continue;
            if (findBlocking(bot, pos, HOVER_CONFIG.routeHalfWidth)) return false;
        }
        previous = point;
    }
    return true;
}

/** 找搆得到 cell、身體塞得下、飛得過去的懸停點，回傳最好的幾個（正上方優先，其他離 BOT 越近越好）。 */
function findHoverSpots(bot, cell) {
    const r = HOVER_CONFIG.searchRadius;
    const candidates = [];
    for (let dy = -1; dy <= 3; dy++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                const feet = new Vec3(cell.x + dx + 0.5, cell.y + dy, cell.z + dz + 0.5);
                if (canReachFrom(feet, cell) && isSpaceClear(bot, feet)) candidates.push(feet);
            }
        }
    }
    const here = bot.entity.position;
    // 最優先：正上方一格（放好後關掉飛行，剛好落在這個方塊上，站著調音）；其他的離 BOT 越近越好
    const isAbove = (feet) => Math.floor(feet.x) === cell.x && Math.floor(feet.z) === cell.z && feet.y === cell.y + 1;
    candidates.sort((a, b) => (isAbove(b) - isAbove(a)) || (a.distanceTo(here) - b.distanceTo(here)));
    const spots = [];
    for (const feet of candidates.slice(0, HOVER_CONFIG.maxPlanTries)) {
        const route = planFlight(bot, here, feet);
        if (route && isRouteRoomy(bot, here, route)) spots.push({ feet, route });
    }
    return spots;
}

/** 沿航道飛（懸停狀態下），到了不落地。 */
async function flyRoute(bot, route, isActive) {
    let interrupted = null;
    const onForcedMove = () => { interrupted = '伺服器把 BOT 拉回原位（這裡不准飛，或飛太快）'; };
    bot.on('forcedMove', onForcedMove);
    let velocity = new Vec3(0, 0, 0);
    let ticks = 0;
    try {
        for (const point of route) {
            while (bot.entity.position.distanceTo(point) > HOVER_CONFIG.arriveDistance || velocity.norm() > HOVER_CONFIG.arriveDistance) {
                if (!isActive()) return { ok: false, reason: '已停止' };
                if (interrupted) return { ok: false, reason: interrupted };
                if (!canFly(bot)) return { ok: false, reason: '伺服器收回飛行權限' };
                if (++ticks > HOVER_CONFIG.maxTicks) return { ok: false, reason: '飛太久還沒到' };
                const step = flightTick(bot.entity.position, velocity, point);
                const next = bot.entity.position.plus(step.move);
                if (!isSpaceClear(bot, next)) {
                    const block = findBlocking(bot, next);
                    return { ok: false, blocked: true, reason: `飛到 ${next.floored()} 會撞到${block ? ` ${block.name} ${block.pos}` : '方塊'}` };
                }
                velocity = step.velocity;
                bot.entity.velocity.set(0, 0, 0);
                bot.entity.position = next;
                await new Promise((resolve) => bot.once('physicsTick', resolve));
            }
        }
        return { ok: true };
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
        bot.entity.velocity.set(0, 0, 0);
    }
}

/**
 * 飛到搆得到 cell 的位置（已經搆得到就不動）。要先 beginHover。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function hoverNear(bot, cell, isActive) {
    let last = null;
    for (let attempt = 1; attempt <= HOVER_CONFIG.maxFlyTries; attempt++) {
        if (canReachFrom(bot.entity.position, cell)) return { ok: true };
        // 每次都從 BOT 現在的位置重新找（上一次可能飛到半路才停下）
        const spots = findHoverSpots(bot, cell);
        if (spots.length === 0) break;
        const spot = spots[0];
        last = await flyRoute(bot, spot.route, isActive);
        if (last.ok || !last.blocked) return last;
        console.log(`⚠️ [建築] 往 ${spot.feet} 的航道被擋住（${last.reason}），換一個位置（第 ${attempt} 次）`);
    }
    if (canReachFrom(bot.entity.position, cell)) return { ok: true };
    return last || { ok: false, reason: `找不到搆得到 ${cell} 又飛得過去的位置` };
}

module.exports = { GoalReachCell, beginHover, endHover, hoverNear, getWithinReach, canReachFrom, bodyOverlapsCell, isRouteRoomy, findBlocking, HOVER_CONFIG };
