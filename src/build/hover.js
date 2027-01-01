// 建築用的飛行：飛到要放方塊的位置（優先正上方）浮著放，放完就關掉飛行落地。伺服器的飛行有時間限制（1800 秒），
// 能不飛就不飛；飛行時間用完（伺服器收回飛行權限）就改用走的。
// 飛的方式跟任務模式的 flight.js 一樣（照原版飛行物理一 tick 一 tick 移動），撞牆檢查直接用它的；
// 路線在 airRoute.js 一格一格找（會從藍圖上方繞過去），這裡另外寫「懸停」，不改 flight.js，任務模式不受影響。
const { Vec3 } = require('vec3');
const { goals: { Goal } } = require('mineflayer-pathfinder');
const { canFly, isSpaceClear } = require('../task/flight');
const { planAirRoute } = require('./airRoute');
const { stepToward } = require('./flyStep');
const spectator = require('./spectator');
const { planAndWalk } = require('../task/movement');
const { waitForCondition, notifyMaster } = require('../core/utils');
const blink = require('../core/blink');

const HOVER_CONFIG = {
    reach: 4.3,            // 眼睛到方塊中心最遠這麼遠才放（原版生存約 4.5，留一點餘裕）
    searchRadius: 3,       // 找懸停點時，以目標為中心往外找幾格
    maxFlyTries: 3,        // 飛到一半被擋住或被伺服器拉回，換下一個懸停點再飛，最多試幾個
    sidePenalty: 2,        // 懸停點不在正上方的額外成本（正上方放完落地剛好站在上面調音）
    arriveDistance: 0.05,
    maxTicks: 1200,
    landTimeoutMs: 5000,
    safeDrop: 3,           // 關掉飛行往下掉最多掉幾格（原版掉超過 3 格會摔傷，受傷撤退會以為被打）；防摔傷（config.NO_FALL）開著就不限
    landSearchRadius: 8,   // 底下是虛空時，往旁邊找幾格內有地板的位置先飛過去再落地
    landSearchDown: 8,     // 找落地點時往下找幾層
    landSearchUp: 3,       // 往上找幾層
    landSpotCount: 12,     // 交給航道規劃的候選落地點數（最近的幾個）
    airLandDrop: null,     // 空中建築模式：放完腳下這麼近（格）內有地板才落地，不然浮著直接飛去下一格；null＝跟 reach 一樣（手搆得到的距離）
    teleportSettleMs: 1500 // 浮著等傳送：被傳送後等這麼久（區塊載入）再看底下有沒有地板
};

const FLAG_FLYING = 0x02;
const EYE_HEIGHT = 1.62;
const HALF_WIDTH = 0.3;
const HEIGHT = 1.8;

const hoverState = new WeakMap(); // bot → { gravity, since, onTeleport? }

function fmt(pos) {
    return `(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`;
}

function setFlying(bot, flying) {
    bot._client.write('abilities', { flags: flying ? FLAG_FLYING : 0 });
}

/** 開始懸停：告訴伺服器在飛，關掉重力。伺服器不准飛時回傳 false。 */
function beginHover(bot) {
    if (!canFly(bot)) return false;
    if (!hoverState.has(bot)) hoverState.set(bot, { gravity: bot.physics.gravity, since: Date.now() });
    stopWaitingForTeleport(bot); // 又開始飛了：之前「傳送走才落地」的等待取消（不然傳送到工地時會在半空中關掉飛行）
    setFlying(bot, true);
    bot.physics.gravity = 0;
    bot.entity.velocity.set(0, 0, 0);
    return true;
}

/**
 * 底下的地板：從腳往下找第一個實心方塊（或水），回傳站在它上面時腳的高度。
 * 一路都是空氣到世界最底 → null（虛空）；遇到沒載入的區塊 → { unknown: true }（不知道，當作有）。
 * @returns {{feetY: number}|{unknown: true}|null}
 */
function floorBelow(bot, pos) {
    const minY = bot.game && typeof bot.game.minY === 'number' ? bot.game.minY : -64;
    if (pos.y < minY) return null; // 已經掉到世界底下
    const x = Math.floor(pos.x);
    const z = Math.floor(pos.z);
    for (let y = Math.floor(pos.y - 1e-6); y >= minY; y--) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (!block) return { unknown: true };
        if (block.boundingBox === 'block' || block.name === 'water') return { feetY: y + 1 };
    }
    return null;
}

/** pos 底下一路到世界最底都是空氣（關掉飛行會掉進虛空）。 */
function isOverVoid(bot, pos = bot.entity.position) {
    return floorBelow(bot, pos) === null;
}

/** 附近有地板、身體塞得下的落地點（腳的位置，格子正中央），由近到遠。 */
function landingSpots(bot, from) {
    const r = HOVER_CONFIG.landSearchRadius;
    const base = from.floored();
    const spots = [];
    for (let dy = -HOVER_CONFIG.landSearchDown; dy <= HOVER_CONFIG.landSearchUp; dy++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                const feet = new Vec3(base.x + dx + 0.5, base.y + dy, base.z + dz + 0.5);
                if (!hasFloor(bot, feet) || !isSpaceClear(bot, feet)) continue;
                spots.push({ feet, penalty: 0, distance: feet.distanceTo(from) });
            }
        }
    }
    return spots.sort((a, b) => a.distance - b.distance).slice(0, HOVER_CONFIG.landSpotCount);
}

/**
 * 關掉飛行前先飛到安全的地方：底下是虛空就飛到旁邊有地板的位置；地板太遠（會摔傷）就先往下飛到地板上方。
 * @returns {Promise<{ok: boolean, reason?: string}>} ok：可以關掉飛行了
 */
async function prepareLanding(bot, saved) {
    const isActive = () => Boolean(bot.entity) && hoverState.get(bot) === saved;
    const here = bot.entity.position.clone();
    const floor = floorBelow(bot, here);
    if (floor && floor.unknown) return { ok: true };
    if (floor) {
        // 防摔傷開著：直接關飛行掉下去（不多花飛行時間往下飛）
        if (here.y - floor.feetY <= HOVER_CONFIG.safeDrop || require('../core/noFall').noFallSettings().enabled) return { ok: true };
        // 地板在很下面：先往下飛到地板上方半格，免得摔傷（飛不下去就算了，照樣落地）
        const down = new Vec3(here.x, floor.feetY + 0.5, here.z);
        const flown = await flyRoute(bot, [down], isActive);
        if (!flown.ok) console.log(`⚠️ [建築] 往下飛到地板上方失敗（${flown.reason}），直接落地，可能會摔傷`);
        return { ok: true };
    }
    const spots = landingSpots(bot, here);
    if (spots.length === 0) return { ok: false, reason: `底下是虛空，旁邊 ${HOVER_CONFIG.landSearchRadius} 格內也找不到有地板的地方` };
    const route = planAirRoute(bot, here, spots);
    if (!route) return { ok: false, reason: '底下是虛空，找不到飛到地板上的路線' };
    const flown = await flyRoute(bot, route.points, isActive);
    if (!flown.ok) return { ok: false, reason: `底下是虛空，飛到地板上失敗（${flown.reason}）` };
    console.log(`🕊️ [建築] 底下是虛空，先飛到有地板的 ${fmt(bot.entity.position)} 再落地`);
    return { ok: true };
}

/** 等傳送（例如受傷撤退 /warp）把 BOT 帶到別的地方，再試一次落地。 */
function waitForTeleport(bot, saved) {
    if (saved.onTeleport) return;
    saved.onTeleport = () => {
        saved.onTeleport = null;
        // 等新位置的區塊載入一下再看底下有沒有地板
        setTimeout(() => { if (hoverState.get(bot) === saved) endHover(bot).catch(() => { }); }, HOVER_CONFIG.teleportSettleMs);
    };
    bot.once('forcedMove', saved.onTeleport);
}

function stopWaitingForTeleport(bot) {
    const saved = hoverState.get(bot);
    if (!saved || !saved.onTeleport) return;
    bot.removeListener('forcedMove', saved.onTeleport);
    saved.onTeleport = null;
}

/**
 * 結束懸停：恢復重力、落地。關掉飛行前先確認不會掉進虛空、不會摔傷（prepareLanding）。
 * 底下是虛空又找不到地板：不關飛行，繼續浮著，等被傳送走（例如受傷撤退的 /warp）再落地。
 * 伺服器已經不准飛的話沒辦法，只能照樣落地。
 * @returns {Promise<{landed: boolean, reason?: string}>}
 */
async function endHover(bot) {
    const saved = hoverState.get(bot);
    if (!saved) return { landed: true };
    if (bot.entity && canFly(bot)) {
        const ready = await prepareLanding(bot, saved);
        if (hoverState.get(bot) !== saved) return { landed: true }; // 準備時被別人落地或重新起飛了
        if (!ready.ok) {
            console.log(`⚠️ [建築] ${ready.reason}，先不關飛行，浮在 ${fmt(bot.entity.position)}，等傳送走再落地`);
            bot.entity.velocity.set(0, 0, 0);
            waitForTeleport(bot, saved);
            return { landed: false, reason: ready.reason };
        }
    }
    stopWaitingForTeleport(bot);
    hoverState.delete(bot);
    bot.physics.gravity = saved.gravity;
    try { setFlying(bot, false); } catch (e) { }
    await waitForCondition(() => !bot.entity || bot.entity.onGround || bot.entity.isInWater, HOVER_CONFIG.landTimeoutMs);
    const seconds = ((Date.now() - saved.since) / 1000).toFixed(1);
    console.log(`🕊️ [建築] 落地，這趟飛了 ${seconds} 秒${bot.entity ? `，站在 ${bot.entity.position.floored()}` : ''}`);
    return { landed: true };
}

/** 正在懸停（浮在空中）。 */
function isHovering(bot) {
    return hoverState.has(bot);
}

/** 腳下 airLandDrop 格內就有地板（沒設就用 reach：手搆得到的距離）。落差超過 3 格 endHover 會先往下飛，不會摔傷。 */
function floorRightBelow(bot) {
    if (!bot.entity) return false;
    const floor = floorBelow(bot, bot.entity.position);
    return Boolean(floor) && !floor.unknown && bot.entity.position.y - floor.feetY <= (HOVER_CONFIG.airLandDrop ?? HOVER_CONFIG.reach) + 1e-6;
}

/**
 * 做完一格之後：一般是飛過去的就落地（飛行有時間限制）。
 * 空中建築模式（bp air on）：腳下近處就有地板才落地，不然浮著，下一格直接從空中飛過去（懸空的建築只能這樣蓋）。
 * 每一輪做完、停下時 buildMode 一定會落地。
 * @param {{flying?: boolean}} reach getWithinReach 的結果
 */
async function afterPlace(bot, reach = {}) {
    if (require('./siteShard').airMode()) {
        if (isHovering(bot) && floorRightBelow(bot)) return endHover(bot);
        return { landed: !isHovering(bot) };
    }
    if (reach.flying) return endHover(bot);
    return { landed: true };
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
 * 飛不過去（被擋住）就 /cgm 觀察者模式穿牆過去；都不行（例如飛行時間用完）才用走的。
 * @param {{topY?: number}} [nav] topY：藍圖最高的方塊 y，飛遠一點時從它上方 2 格繞過去
 * @returns {Promise<{ok: boolean, flying: boolean, walked?: boolean, spectated?: boolean, reason?: string}>}
 */
async function getWithinReach(bot, cell, isActive, nav = {}) {
    if (spectator.isSpectator(bot)) {
        // 例如上次切回來失敗、斷線重連後還在觀察者模式：觀察者模式放不了方塊
        const left = await spectator.leave(bot, isActive);
        if (!left.ok) return { ok: false, flying: false, reason: left.reason };
    }
    if (canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false };
    let flyReason = '伺服器現在不准飛';
    if (beginHover(bot)) {
        const move = await hoverNear(bot, cell, isActive, nav);
        if (move.ok) return { ok: true, flying: true };
        await endHover(bot);
        flyReason = move.reason;
        if (!isActive()) return { ok: false, flying: false, reason: '已停止' };
        if (canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false };
    }
    let spectateReason = '';
    if (spectator.available(bot)) {
        const ghost = await spectateNear(bot, cell, isActive);
        if (ghost.ok) return ghost;
        if (!isActive()) return { ok: false, flying: false, reason: '已停止' };
        spectateReason = `，${spectator.command()} 也不行（${ghost.reason}）`;
    }
    const goal = new GoalReachCell(cell);
    if ((await blink.blinkTravel(bot, goal, { isActive, label: '建築瞬移' })).arrived && canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false, walked: true };
    const walk = await planAndWalk(bot, goal, isActive);
    if (walk.ok && canReachFrom(bot.entity.position, cell)) return { ok: true, flying: false, walked: true };
    return { ok: false, flying: false, reason: `飛不過去（${flyReason}）${spectateReason}，走也走不到（${walk.reason || '走完還是搆不到'}）` };
}

/** 站在 feet 時腳下是實心方塊（不用飛就站得住）。 */
function hasFloor(bot, feet) {
    const below = bot.blockAt(feet.offset(0, -1, 0).floored());
    return Boolean(below) && below.boundingBox === 'block';
}

/**
 * /cgm 觀察者模式穿牆飛到 cell 旁邊：挑身體塞得下又搆得到的位置，優先「站得住」的（切回來不用再飛），
 * 再來是正上方、離 BOT 近的。到了確認安全才切回來；落腳點懸空就切回來馬上懸停。
 * @returns {Promise<{ok: boolean, flying: boolean, spectated?: boolean, reason?: string}>}
 */
async function spectateNear(bot, cell, isActive) {
    const here = bot.entity.position.clone();
    // 不能飛的話，切回來會直接往下掉：底下是虛空的位置不去
    const flyable = canFly(bot);
    const spots = hoverSpots(bot, cell)
        .map((spot) => ({ ...spot, standing: hasFloor(bot, spot.feet) }))
        .filter((spot) => flyable || spot.standing || !isOverVoid(bot, spot.feet));
    if (spots.length === 0) return { ok: false, flying: false, reason: `${cell} 旁邊沒有身體塞得下又搆得到的位置` };
    const score = (spot) => (spot.standing ? 0 : 100) + spot.penalty + spot.feet.distanceTo(here);
    spots.sort((a, b) => score(a) - score(b));
    const spot = spots[0];

    const since = Date.now();
    if (!await spectator.enter(bot, isActive)) return { ok: false, flying: false, reason: '切不到觀察者模式' };
    const moved = await spectator.moveThrough(bot, spot.feet, isActive);
    const left = await spectator.leave(bot, isActive);
    const seconds = ((Date.now() - since) / 1000).toFixed(1);
    console.log(`👻 [建築] ${spectator.command()} 穿牆：${fmt(here)} → ${fmt(bot.entity.position)}，用了 ${seconds} 秒${moved.ok ? '' : `（${moved.reason}）`}`);
    if (!left.ok) return { ok: false, flying: false, reason: left.reason };
    if (!isActive()) return { ok: false, flying: false, reason: '已停止' };
    if (!moved.ok) return { ok: false, flying: false, reason: moved.reason };
    if (left.movedBack) return { ok: false, flying: false, reason: '切回來後被傳回別的地方' };

    if (!spot.standing && beginHover(bot)) {
        if (canReachFrom(bot.entity.position, cell)) return { ok: true, flying: true, spectated: true };
        await endHover(bot);
        return { ok: false, flying: false, reason: '穿牆過去後還是搆不到' };
    }
    if (!spot.standing) {
        // 不能飛：會掉下去，掉完看看還搆不搆得到
        await waitForCondition(() => bot.entity.onGround || bot.entity.isInWater, HOVER_CONFIG.landTimeoutMs);
    }
    return canReachFrom(bot.entity.position, cell)
        ? { ok: true, flying: false, spectated: true }
        : { ok: false, flying: false, reason: '穿牆過去後還是搆不到' };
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

/** 搆得到 cell、身體塞得下的懸停點（腳的位置，格子正中央）；正上方一格沒有額外成本，其他的有。 */
function hoverSpots(bot, cell) {
    const r = HOVER_CONFIG.searchRadius;
    const spots = [];
    for (let dy = -1; dy <= 3; dy++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                const feet = new Vec3(cell.x + dx + 0.5, cell.y + dy, cell.z + dz + 0.5);
                if (!canReachFrom(feet, cell) || !isSpaceClear(bot, feet)) continue;
                const above = dx === 0 && dz === 0 && dy === 1;
                spots.push({ feet, penalty: above ? 0 : HOVER_CONFIG.sidePenalty });
            }
        }
    }
    return spots;
}

/**
 * 從 from 往 point 瞬移一步能到哪：最多 BLINK_CONFIG.stepBlocks 格，整段每 sampleStep 格檢查身體塞得下。
 * 中間有東西擋就回傳 null（這一段改照原版速度飛）。
 */
function blinkStep(bot, from, point) {
    const distance = from.distanceTo(point);
    const length = Math.min(distance, blink.BLINK_CONFIG.stepBlocks);
    if (length < 1e-6) return point.clone();
    const direction = point.minus(from).scaled(1 / distance);
    for (let d = blink.BLINK_CONFIG.sampleStep; d < length; d += blink.BLINK_CONFIG.sampleStep) {
        if (!isSpaceClear(bot, from.plus(direction.scaled(d)))) return null;
    }
    const next = length >= distance ? point.clone() : from.plus(direction.scaled(length));
    return isSpaceClear(bot, next) ? next : null;
}

/** 沿航道飛（懸停狀態下），到了不落地。config 開了瞬移就一 tick 跳好幾格（被拉回就改回原版速度）。 */
async function flyRoute(bot, route, isActive) {
    let interrupted = null;
    let blinking = blink.blinkAllowed();
    const start = bot.entity.position.clone();
    let blinkTicks = 0;
    const onForcedMove = () => {
        if (blinking) {
            blink.markRejected('建築飛行瞬移', '伺服器把 BOT 拉回原位', (text) => notifyMaster(bot, text));
            blinking = false;
        }
        interrupted = '伺服器把 BOT 拉回原位（這裡不准飛，或飛太快）';
    };
    bot.on('forcedMove', onForcedMove);
    let velocity = new Vec3(0, 0, 0);
    let ticks = 0;
    try {
        for (const point of route) {
            let arrived = bot.entity.position.distanceTo(point) <= HOVER_CONFIG.arriveDistance;
            while (!arrived) {
                if (!isActive()) return { ok: false, reason: '已停止' };
                if (interrupted) return { ok: false, retry: true, reason: interrupted };
                if (!canFly(bot)) return { ok: false, reason: '伺服器收回飛行權限' };
                if (++ticks > HOVER_CONFIG.maxTicks) return { ok: false, reason: '飛太久還沒到' };
                const jump = blinking ? blinkStep(bot, bot.entity.position, point) : null;
                if (jump) {
                    blinkTicks++;
                    arrived = jump.distanceTo(point) < 1e-6;
                    velocity = new Vec3(0, 0, 0);
                    bot.entity.velocity.set(0, 0, 0);
                    bot.entity.position = jump;
                    await new Promise((resolve) => bot.once('physicsTick', resolve));
                    continue;
                }
                const step = stepToward(bot.entity.position, velocity, point);
                if (!isSpaceClear(bot, step.next)) {
                    const block = findBlocking(bot, step.next);
                    return { ok: false, retry: true, reason: `從 ${fmt(bot.entity.position)} 飛到 ${fmt(step.next)} 會撞到${block ? ` ${block.name} ${block.pos}` : '方塊'}` };
                }
                velocity = step.velocity;
                arrived = step.arrived;
                bot.entity.velocity.set(0, 0, 0);
                bot.entity.position = step.next;
                await new Promise((resolve) => bot.once('physicsTick', resolve));
            }
        }
        if (blinkTicks > 0) {
            // 瞬移完等幾 tick，看伺服器有沒有拉回去（拉回去 onForcedMove 會記下來，這次改原版速度重飛）
            for (let i = 0; i < blink.BLINK_CONFIG.settleTicks && !interrupted; i++) await new Promise((resolve) => bot.once('physicsTick', resolve));
            if (interrupted) return { ok: false, retry: true, reason: interrupted };
            if (start.distanceTo(bot.entity.position) >= blink.BLINK_CONFIG.minDistance) {
                console.log(`⚡ [建築] 瞬移飛行 ${fmt(start)} → ${fmt(bot.entity.position)}，${blinkTicks} tick`);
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
 * 被擋住或被伺服器拉回，就把那個懸停點排除，從 BOT 現在的位置重新找路線。
 * @param {{topY?: number}} [nav]
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function hoverNear(bot, cell, isActive, nav = {}) {
    const excluded = new Set();
    let last = null;
    for (let attempt = 1; attempt <= HOVER_CONFIG.maxFlyTries; attempt++) {
        if (canReachFrom(bot.entity.position, cell)) return { ok: true };
        const spots = hoverSpots(bot, cell).filter((spot) => !excluded.has(spot.feet.toString()));
        if (spots.length === 0) break;
        const route = planAirRoute(bot, bot.entity.position, spots, { topY: nav.topY });
        if (!route) return { ok: false, reason: `從 ${bot.entity.position.floored()} 找不到飛到 ${cell} 旁邊的路線（被圍住了？）` };
        last = await flyRoute(bot, route.points, isActive);
        if (last.ok || !last.retry) return last;
        excluded.add(route.goal.feet.toString());
        console.log(`⚠️ [建築] 飛往 ${route.goal.feet} 失敗（${last.reason}），換一個位置（第 ${attempt} 次）`);
    }
    if (canReachFrom(bot.entity.position, cell)) return { ok: true };
    return last || { ok: false, reason: `${cell} 旁邊沒有身體塞得下又搆得到的位置` };
}

module.exports = { GoalReachCell, beginHover, endHover, flyRoute, isHovering, afterPlace, floorRightBelow, floorBelow, isOverVoid, landingSpots, hoverNear, getWithinReach, spectateNear, hasFloor, canReachFrom, bodyOverlapsCell, hoverSpots, findBlocking, HOVER_CONFIG };
