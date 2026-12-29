// 瞬移：沿直線一 tick 移動好幾格（不是走路），伺服器沒擋就比走路快很多。分類倉儲走路、建築飛行都用它。
// 有些伺服器的防作弊會擋（把 BOT 拉回原位），所以：
//   1. 預設關閉；先私訊 tptest 測試，伺服器沒把 BOT 拉回來，才到 config.local.js 寫 BLINK: true 打開
//   2. 走路：先用 pathfinder 算好路線，路線上同一個高度、直線沒方塊擋、終點腳下實心的那一段才瞬移，
//      上下樓梯那幾步照常走（不穿牆、不懸空）。建築飛行：航道每一段直線檢查身體塞得下才瞬移
//   3. 被拉回去多半只是伺服器 LAG（實測廢土沒禁止瞬移）：照樣繼續瞬移（pullPauseMs 0 = 不暫停）；
//      pullWindowMs 內被拉回 warnPulls 次印一行提醒（可能 LAG），maxPulls 次才當作伺服器不准，這次開機不再瞬移，也私訊主人
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const config = require('../../config');
const { withTimeout, haltBot, errorMessage, notifyMaster } = require('./utils');

const BLINK_CONFIG = {
    stepBlocks: 8,       // 每 tick 最多移動幾格（原版超過 10 格會被判定「移動太快」）
    minDistance: 3,      // 比這近就用走的
    settleTicks: 6,      // 到了之後等幾 tick，看伺服器有沒有拉回去
    sampleStep: 0.25,    // 檢查路線時每隔幾格看一次
    halfWidth: 0.3,      // 玩家身體半寬
    testDistance: 5,     // tptest 移動幾格
    lookahead: 48,       // 沿路線找「最遠能直接瞬移到」的點時，往後看幾個路線點
    planTimeoutMs: 2000, // 算路線最多想多久
    maxHops: 12,         // 一次規劃最多接幾段（轉幾個彎）
    maxLift: 6,          // 從上面越過去時最多抬高幾格
    maxRounds: 12,       // 瞬移一段 → 走一小段（上下樓梯）→ 重算路線，最多幾輪
    walkStepTimeoutMs: 10000,
    pullPauseMs: 0,              // 被拉回一次：暫停這麼久不瞬移（0 = 不暫停，照樣瞬移）
    warnPulls: 10,               // pullWindowMs 內被拉回這麼多次：印 LOG 提醒可能 LAG（還是照樣瞬移）
    maxPulls: 20,                // pullWindowMs 內被拉回這麼多次 → 這次開機關掉瞬移
    pullWindowMs: 10 * 60 * 1000
};

/** config 有沒有打開瞬移（BLINK: true；舊的 SORT: { BLINK: true } 也算）。 */
function blinkEnabled() {
    return config.BLINK === true || Boolean(config.SORT && config.SORT.BLINK === true);
}

/** 被拉回的紀錄。rejected：現在不能瞬移（暫停中或已關掉）；設成 false 會清掉紀錄（tptest、測試用）。 */
const state = {
    pulls: [],          // 被拉回的時間
    pausedUntil: 0,
    disabled: false,
    lastResult: null,
    get rejected() { return this.disabled || Date.now() < this.pausedUntil; },
    set rejected(value) {
        if (value) {
            this.disabled = true;
        } else {
            this.pulls = [];
            this.pausedUntil = 0;
            this.disabled = false;
        }
    }
};

/** 現在可以瞬移：config 打開了、沒在暫停、這次開機沒被關掉。 */
const blinkAllowed = () => blinkEnabled() && !state.rejected;

/**
 * 伺服器把 BOT 拉回去了：先暫停一下（可能只是 LAG）；短時間內被拉回太多次才這次開機關掉。
 * @param {(text: string) => void} [notify] 關掉時私訊主人
 */
function markRejected(where, reason, notify) {
    const now = Date.now();
    state.pulls = state.pulls.filter((t) => now - t < BLINK_CONFIG.pullWindowMs);
    state.pulls.push(now);
    if (state.pulls.length >= BLINK_CONFIG.maxPulls) {
        if (!state.disabled) {
            const text = `⚠️ [瞬移] ${where}：${reason}。${Math.round(BLINK_CONFIG.pullWindowMs / 60000)} 分鐘內被拉回 ${state.pulls.length} 次，伺服器應該不准，這次開機改用走的／照原版速度飛`;
            console.log(text);
            if (notify) notify(text);
        }
        state.disabled = true;
        return;
    }
    if (BLINK_CONFIG.pullPauseMs > 0) state.pausedUntil = now + BLINK_CONFIG.pullPauseMs;
    const minutes = Math.round(BLINK_CONFIG.pullWindowMs / 60000);
    const pause = BLINK_CONFIG.pullPauseMs > 0 ? `，先暫停 ${BLINK_CONFIG.pullPauseMs / 1000} 秒改用走的` : '，照樣瞬移';
    if (state.pulls.length === BLINK_CONFIG.warnPulls) {
        console.log(`⚠️ [瞬移] ${where}：${reason}。${minutes} 分鐘內被拉回 ${state.pulls.length} 次，可能是 LAG${pause}（${BLINK_CONFIG.maxPulls} 次才改用走的）`);
    } else {
        console.log(`⚠️ [瞬移] ${where}：${reason}（${minutes} 分鐘內第 ${state.pulls.length} 次${pause}）`);
    }
}


const isSolid = (block) => Boolean(block) && block.boundingBox === 'block';
/**
 * 路線點那格的正中央（腳的位置）。pathfinder 整理過的路線點本來就是 x.5（Math.floor + 0.5），
 * 不能再加 0.5（以前加了，點全跑到格子邊角，貼著走道旁的箱子，幾乎都判定擋住）。
 */
const cellCenter = (node) => new Vec3(Math.floor(node.x) + 0.5, node.y, Math.floor(node.z) + 0.5);
const fmt = (pos) => `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`;

/**
 * 方塊的碰撞箱（相對方塊座標的 [minX, minY, minZ, maxX, maxY, maxZ] 列表）。有 shapes 照真正的形狀
 * （箱子每邊比一格小 1/16、半磚只有半格…）；沒有 shapes 的（測試的假方塊）實心就當整格。
 */
function blockBoxes(block) {
    if (!block || block.boundingBox !== 'block') return [];
    if (Array.isArray(block.shapes) && block.shapes.length > 0) return block.shapes;
    return [[0, 0, 0, 1, 1, 1]];
}

/** 身體（0.6 寬、1.8 高）放在 feet 這個位置，會不會碰到方塊（照方塊真正的形狀算）。 */
function bodyClear(bot, feet) {
    const w = BLINK_CONFIG.halfWidth - 0.01;
    const body = [feet.x - w, feet.y + 0.01, feet.z - w, feet.x + w, feet.y + 1.79, feet.z + w];
    for (let x = Math.floor(body[0]); x <= Math.floor(body[3]); x++) {
        for (let y = Math.floor(body[1]); y <= Math.floor(body[4]); y++) {
            for (let z = Math.floor(body[2]); z <= Math.floor(body[5]); z++) {
                for (const [x0, y0, z0, x1, y1, z1] of blockBoxes(bot.blockAt(new Vec3(x, y, z)))) {
                    if (body[0] < x + x1 && body[3] > x + x0 && body[1] < y + y1 && body[4] > y + y0 && body[2] < z + z1 && body[5] > z + z0) return false;
                }
            }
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
    // 伺服器送來位置校正（forcedMove）才是真的被拉回；記下是第幾步、被放到哪裡
    let pulledBack = null;
    let step = 0;
    const steps = Math.max(1, Math.ceil(from.distanceTo(to) / BLINK_CONFIG.stepBlocks));
    const onForcedMove = () => { if (!pulledBack) pulledBack = { at: bot.entity.position.clone(), step }; };
    bot.on('forcedMove', onForcedMove);
    try {
        for (let i = 1; i <= steps && !pulledBack; i++) {
            step = i;
            bot.entity.velocity.set(0, 0, 0);
            bot.entity.position = from.plus(to.minus(from).scaled(i / steps));
            await nextTick(bot);
        }
        step = steps + 1; // 已經到了、在等伺服器有沒有意見
        for (let i = 0; i < BLINK_CONFIG.settleTicks && !pulledBack; i++) await nextTick(bot);
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
    }
    if (pulledBack) {
        const when = pulledBack.step > steps ? '到了之後' : `第 ${pulledBack.step}/${steps} 步`;
        return { ok: false, rejected: true, reason: `伺服器把 BOT 拉回去了：${fmt(from)} 要去 ${fmt(to)}，${when}伺服器把位置改成 ${fmt(pulledBack.at)}` };
    }
    const off = bot.entity.position.distanceTo(to);
    if (off > 0.5) {
        // 伺服器沒說話，是 BOT 自己沒停在目標（被方塊或實體推開、掉下去、跳起來）：不算被拉回，改用走的
        return { ok: false, reason: `瞬移後沒停在目標（伺服器沒拉回）：${fmt(from)} 要去 ${fmt(to)}，停在 ${fmt(bot.entity.position)}，差 ${off.toFixed(1)} 格` };
    }
    return { ok: true };
}

/**
 * 能瞬移就瞬移到 cell（方塊座標，站在正中央）。沒開、太近、被拉回過、路線不行都回傳 false（呼叫端改用走的）。
 * @param {boolean} [enabled] 預設看 config 的 BLINK
 */
async function tryBlink(bot, cell, enabled = blinkEnabled()) {
    if (!enabled || state.rejected) return false;
    const to = new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5);
    if (bot.entity.position.distanceTo(to) < BLINK_CONFIG.minDistance || !bot.entity.onGround) return false;
    const result = await blinkTo(bot, to);
    if (result.rejected) markRejected('走路瞬移', result.reason, (text) => notifyMaster(bot, text));
    return result.ok;
}

/**
 * 沿著路線點（腳的位置）能瞬移就瞬移：從現在的位置找最遠一個可以直接瞬移到的點，跳過去，再從那裡找下一個。
 * 遇到要上下的地方（下一段不能瞬移）就停。
 * @returns {Promise<{index: number, count: number, rejected?: boolean}>} index：下一個還沒到的路線點
 */
async function blinkAlongPoints(bot, points) {
    const from = bot.entity.position.clone();
    const chain = planChain(bot, from, points, 0);
    const reached = chain.length > 0 ? chain[chain.length - 1] : null;
    if (!reached || from.distanceTo(reached.to) < BLINK_CONFIG.minDistance) {
        // 記下為什麼沒瞬移（給 blinkTravel 印出來）：離起點夠遠的第一個路線點被什麼擋住
        const far = points.find((p) => from.distanceTo(p) >= BLINK_CONFIG.minDistance);
        const reason = !far ? '剩下的路不到 3 格' : blinkProblem(bot, from, far) || '直線能到的點都不到 3 格';
        const route = points.slice(0, 6).map((p) => `${Math.floor(p.x)},${Math.floor(p.z)}`).join(' → ');
        return { index: 0, count: 0, reason: `從 ${fmt(from)}：${reason}；路線前幾格 ${route}` };
    }
    let count = 0;
    for (const hop of chain) {
        const result = await blinkTo(bot, hop.to);
        if (result.rejected) return { index: hop.j < 0 ? 0 : hop.j, count, rejected: true, reason: result.reason };
        if (!result.ok) return { index: hop.j < 0 ? 0 : hop.j, count, reason: result.reason || '瞬移沒成功' };
        count++;
    }
    return { index: reached.j + 1, count };
}

/**
 * 一段一段接下去：每段都瞬移到「從目前位置直線到得了、最遠的路線點」，到了再找下一段（轉幾個彎就分幾段，
 * 每段都是直線，不會斜著擦到 1 格寬走道兩旁、箱子之間空隙的箱子角）。一開始哪個點都直線到不了，
 * 先對齊目前這格的正中央。只規劃不移動。
 * @returns {Array<{to: Vec3, j: number}>} j 是路線點的索引（-1 代表對齊用的這格正中央）
 */
function planChain(bot, from, points, index) {
    const chain = [];
    let cur = from;
    let next = index;
    while (next < points.length && chain.length < BLINK_CONFIG.maxHops) {
        const last = Math.min(points.length - 1, next + BLINK_CONFIG.lookahead);
        let best = -1;
        for (let j = last; j >= next; j--) {
            if (!blinkProblem(bot, cur, points[j])) { best = j; break; }
        }
        // 比直線更遠的點，拆成 L 形兩段（先橫再直、或先直再橫）到得了的話走 L 形：
        // 路線斜著鑽進箱子中間的空隙時，斜線會擦到箱子角，先對齊空隙再直直進去就不會
        const corner = lCorner(bot, cur, points, Math.max(best + 1, next), last);
        if (corner) {
            chain.push({ to: corner.mid, j: -1 });
            chain.push({ to: points[corner.j], j: corner.j });
            cur = points[corner.j];
            next = corner.j + 1;
            continue;
        }
        if (best < 0) {
            if (chain.length > 0) break;
            const center = new Vec3(Math.floor(cur.x) + 0.5, cur.y, Math.floor(cur.z) + 0.5);
            if (cur.distanceTo(center) < 0.05 || blinkProblem(bot, cur, center)) break;
            chain.push({ to: center, j: -1 });
            cur = center;
            continue;
        }
        chain.push({ to: points[best], j: best });
        cur = points[best];
        next = best + 1;
    }
    // 結尾只對齊、沒前進的不算
    while (chain.length > 0 && chain[chain.length - 1].j < 0) chain.pop();
    return chain;
}

/**
 * 找最遠的路線點 j（from ～ to 之間），從 cur 拆成 L 形兩段（轉角在 (j.x, cur.z) 或 (cur.x, j.z)）兩段都直線過得去。
 * 找不到回傳 null。
 * @returns {{mid: Vec3, j: number}|null}
 */
function lCorner(bot, cur, points, from, to) {
    for (let j = to; j >= from; j--) {
        const p = points[j];
        if (Math.abs(p.y - cur.y) > 0.01) continue;
        for (const mid of [new Vec3(p.x, cur.y, cur.z), new Vec3(cur.x, cur.y, p.z)]) {
            if (mid.distanceTo(cur) < 0.05 || mid.distanceTo(p) < 0.05) continue;
            if (!blinkProblem(bot, cur, mid) && !blinkProblem(bot, mid, p)) return { mid, j };
        }
    }
    return null;
}

/** from 到 to 這條線上，身體每隔 sampleStep 都碰不到方塊（不管高度、腳下）。 */
function segmentClear(bot, from, to) {
    const distance = from.distanceTo(to);
    for (let d = 0; d <= distance; d += BLINK_CONFIG.sampleStep) {
        if (!bodyClear(bot, distance === 0 ? from : from.plus(to.minus(from).scaled(d / distance)))) return false;
    }
    return bodyClear(bot, to);
}

/**
 * 從上面越過去的路線：往上抬 lift 格 → 橫越到目標正上方 → 落下。從 1 格開始往上試，找三段都沒擋的最低高度。
 * 目標腳下要實心。找不到回傳 { reason }。
 * @returns {{points: Vec3[], lift: number}|{reason: string}}
 */
function airRoute(bot, from, target) {
    if (Math.abs(from.y - target.y) > BLINK_CONFIG.maxLift) return { reason: '起點終點高度差太多' };
    if (!isSolid(bot.blockAt(target.offset(0, -0.5, 0).floored()))) return { reason: '終點腳下不是實心' };
    const base = Math.max(from.y, target.y);
    for (let lift = 1; lift <= BLINK_CONFIG.maxLift; lift++) {
        const up = new Vec3(from.x, base + lift, from.z);
        const over = new Vec3(target.x, base + lift, target.z);
        if (!segmentClear(bot, from, up)) return { reason: `頭上 ${lift} 格內有方塊（天花板太低）` };
        if (segmentClear(bot, up, over) && segmentClear(bot, over, target)) return { points: [up, over, target], lift: base + lift - from.y };
    }
    return { reason: `抬高 ${BLINK_CONFIG.maxLift} 格內橫越的路上都有方塊擋著` };
}

/**
 * 從上面越過去：照 airRoute 一段一段移動（每 tick 最多 stepBlocks 格），不開飛行模式（只有幾個 tick 在空中）。
 * @returns {Promise<{ok: boolean, rejected?: boolean, reason?: string, lift?: number}>}
 */
async function airBlink(bot, target) {
    const from = bot.entity.position.clone();
    const route = airRoute(bot, from, target);
    if (route.reason) return { ok: false, reason: route.reason };
    let pulledBack = null;
    const onForcedMove = () => { if (!pulledBack) pulledBack = bot.entity.position.clone(); };
    bot.on('forcedMove', onForcedMove);
    try {
        let cur = from;
        for (const point of route.points) {
            const steps = Math.max(1, Math.ceil(cur.distanceTo(point) / BLINK_CONFIG.stepBlocks));
            for (let i = 1; i <= steps && !pulledBack; i++) {
                bot.entity.velocity.set(0, 0, 0);
                bot.entity.position = cur.plus(point.minus(cur).scaled(i / steps));
                await nextTick(bot);
            }
            if (pulledBack) break;
            cur = point;
        }
        for (let i = 0; i < BLINK_CONFIG.settleTicks && !pulledBack; i++) await nextTick(bot);
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
    }
    if (pulledBack) {
        return { ok: false, rejected: true, reason: `從上面越過去時伺服器把 BOT 拉回去了：要去 ${fmt(target)}，伺服器把位置改成 ${fmt(pulledBack)}` };
    }
    if (bot.entity.position.distanceTo(target) > 0.6) {
        return { ok: false, reason: `從上面越過去後沒停在目標（伺服器沒拉回）：要去 ${fmt(target)}，停在 ${fmt(bot.entity.position)}` };
    }
    return { ok: true, lift: route.lift };
}

/**
 * 用瞬移走到 goal（pathfinder 的 goal）：算好路線，平的直線段瞬移，上下樓梯那幾步走路，走完重算再瞬移。
 * 沒開、被拉回過、算不出路線都直接回傳（呼叫端照常用走的走完剩下的路）。
 * @param {import('mineflayer').Bot} bot
 * @param {object} goal mineflayer-pathfinder 的 goal
 * @param {{movements?: object, isActive?: () => boolean, label?: string}} [options]
 * @returns {Promise<{arrived: boolean, blinks: number}>}
 */
async function blinkTravel(bot, goal, { movements, isActive = () => true, label = '走路瞬移' } = {}) {
    const result = { arrived: false, blinks: 0 };
    const moves = movements || (bot.pathfinder && bot.pathfinder.movements);
    if (!blinkAllowed() || !moves || typeof bot.pathfinder.getPathTo !== 'function') return result;
    const atGoal = () => goal.isEnd(bot.entity.position.floored());
    const start = bot.entity.position.clone();
    let why = null; // 第一個沒瞬移的原因（整段都沒瞬移時印出來）
    for (let round = 0; round < BLINK_CONFIG.maxRounds && isActive(); round++) {
        if (atGoal()) break;
        if (!bot.entity.onGround) { why = why || '沒站在地上'; break; }
        haltBot(bot);
        const plan = bot.pathfinder.getPathTo(moves, goal, BLINK_CONFIG.planTimeoutMs);
        if (!plan || plan.status === 'noPath' || !plan.path || plan.path.length === 0) { why = why || `算不出路線（${plan ? plan.status : '沒有結果'}）`; break; }
        const points = plan.path.map(cellCenter);
        const jump = await blinkAlongPoints(bot, points);
        if (jump.reason) why = why || jump.reason;
        result.blinks += jump.count;
        if (jump.rejected) {
            markRejected(label, jump.reason || `伺服器把 BOT 拉回去了（現在在 ${fmt(bot.entity.position)}）`, (text) => notifyMaster(bot, text));
            break;
        }
        if (jump.index >= points.length) continue; // 整條都跳完了，下一輪看到了沒
        // 下一段要上下（樓梯、半磚）或路窄：走到那個路線點再重算
        const next = plan.path[jump.index];
        const before = bot.entity.position.clone();
        try {
            // 用呼叫端給的走法走（不是 BOT 目前的預設），走完換回來
            const previous = bot.pathfinder.movements;
            if (moves !== previous) bot.pathfinder.setMovements(moves);
            try {
                await withTimeout(bot.pathfinder.goto(new goals.GoalBlock(next.x, next.y, next.z)), BLINK_CONFIG.walkStepTimeoutMs, '走路逾時');
            } finally {
                if (moves !== previous && previous) bot.pathfinder.setMovements(previous);
            }
        } catch (err) {
            if (isActive()) console.log(`⚠️ [瞬移] 中間走一小段失敗：${errorMessage(err)}`);
        } finally {
            haltBot(bot);
        }
        if (jump.count === 0 && bot.entity.position.distanceTo(before) < 0.5) break; // 跳不了也走不動
    }
    // 地面上一段都沒瞬移成：試從上面越過去（往上 → 橫越 → 落到路線終點）
    if (result.blinks === 0 && !atGoal() && isActive() && bot.entity.onGround && blinkAllowed()) {
        const plan = bot.pathfinder.getPathTo(moves, goal, BLINK_CONFIG.planTimeoutMs);
        const end = plan && plan.path && plan.path.length > 0 ? plan.path[plan.path.length - 1] : null;
        if (end && goal.isEnd(new Vec3(end.x, end.y, end.z).floored())) {
            const target = cellCenter(end);
            const air = bot.entity.position.distanceTo(target) < BLINK_CONFIG.minDistance ? { ok: false } : await airBlink(bot, target);
            if (air.rejected) {
                markRejected(label, air.reason, (text) => notifyMaster(bot, text));
            } else if (air.ok) {
                result.blinks += 1;
                why = null;
                console.log(`🕊️ [瞬移] ${label}：從上面越過去（抬高 ${air.lift} 格）`);
            } else if (air.reason) {
                why = `${why || ''}${why ? '；' : ''}從上面也過不去：${air.reason}`;
            }
        }
    }
    result.arrived = atGoal();
    if (result.blinks > 0) console.log(`⚡ [瞬移] ${label}：${fmt(start)} → ${fmt(bot.entity.position)}，瞬移 ${result.blinks} 段${result.arrived ? '' : '（剩下的用走的）'}`);
    else if (why && !/不到 3 格/.test(why)) {
        // 完全沒瞬移、原因又不是「路太短」：寫出原因，方便查（例如每段都被擋、沒站在地上）
        console.log(`🐢 [瞬移] ${label}：${fmt(start)} 這段沒瞬移，用走的${why ? `（${why}）` : ''}`);
    }
    return result;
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
            return `❌ 伺服器不准瞬移：${go.reason}。BLINK 保持關閉，倉儲、建築照常走路／飛`;
        }
        const back = await blinkTo(bot, start);
        state.lastResult = back.ok;
        return back.ok
            ? `✅ 瞬移測試成功：${fmt(start)} → ${fmt(to)} → 回原地，伺服器沒擋。可以到 config.local.js 加 BLINK: true 打開（分類倉儲、建築都會用）（之後被拉回會自動改用走的）`
            : `⚠️ 去程成功、回程被擋：${back.reason}。建議先不要開`;
    }
    return `❌ 附近找不到 ${BLINK_CONFIG.testDistance} 格直線沒擋的平地可以測（${[...new Set(tried)].join('、')}），換個空曠的地方再測`;
}

module.exports = {
    cellCenter, planChain, lCorner, airRoute, airBlink, blinkTo, tryBlink, blinkTravel, blinkAlongPoints, testBlink, blinkProblem, blinkEnabled, blinkAllowed, markRejected, BLINK_CONFIG, blinkState: state };
