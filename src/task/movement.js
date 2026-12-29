// 任務走位：goto 走到指定格並站到正中央；face 轉向 F3 角度。
const { Vec3 } = require('vec3');
const { goals: { GoalBlock, GoalNear } } = require('mineflayer-pathfinder');
const { safeMovements, applyWild } = require('../core/safeMovements');
const { withTimeout, haltBot, errorMessage, fromMinecraftAngles } = require('../core/utils');
const { TASK_CONFIG, positionText } = require('./shared');
const { TaskMovements, jumpBoostLevel, JUMP_CONFIG } = require('./pathMoves');
const { canFly, flyTo, FLIGHT_CONFIG } = require('./flight');

/**
 * near：不用精準站到那一格，走到離它 near 格內就好（目標站不上去、或只是要往那邊靠近時用）。
 */
async function goToBlock(bot, [x, y, z], isActive, { near = 0 } = {}) {
    lastStraightWalk = null;
    lastFlightFailure = null;
    const hereText = positionText(bot);
    const distance = Math.round(bot.entity.position.distanceTo(new Vec3(x + 0.5, y, z + 0.5)));
    const level = jumpBoostLevel(bot);
    console.log(`🚶 [任務步驟] 從 ${hereText} 走到 (${x}, ${y}, ${z})，距離 ${distance} 格`
        + `（跳躍提升：${level > 0 ? `${level} 級` : '沒有'}；${canFly(bot) ? '可以飛' : '不能飛'}）`);

    // 太遠代表前面的傳送沒成功，路徑也算不出來，直接回報位置比較好查
    if (distance > TASK_CONFIG.gotoMaxDistance) {
        throw new Error(`目前在 ${hereText}，離目標還有 ${distance} 格，前面的傳送可能沒成功`);
    }

    if (near > 0) return approach(bot, [x, y, z], near, isActive, hereText);
    checkStandable(bot, x, y, z);

    // ⓪ 伺服器准飛、距離又夠遠：直接飛過去落地；飛不成就照常用走的
    if (distance >= FLIGHT_CONFIG.minDistance && await tryFly(bot, x, y, z, isActive, '改用走的')) return;
    if (!isActive()) return;

    // ① 先把整條路線算完再走。pathfinder 預設「邊算邊走」：還沒算出路線時會先往
    //    「直線距離最接近目標的點」走，目標其實到不了的話，那個點就是牆邊，於是一直撞牆。
    let exact = await planAndWalk(bot, new GoalBlock(x, y, z), isActive);
    if (!isActive()) return;
    // 有跳躍提升 II 時路線會用「往上跳 2 格」的捷徑（走到一半才拿到效果也會改走捷徑），實際跳不上去就卡住：
    // 改用一般走法（不跳 2 格）重算一次，通常繞一下就到了
    let noJump2 = false;
    if (!exact.ok && exact.planned && jumpBoostLevel(bot) >= JUMP_CONFIG.minLevelForTwoBlocks) {
        noJump2 = true;
        console.log(`🚶 [任務步驟] 照路線走卡住了（${exact.reason}），可能是「跳 2 格」的捷徑跳不上去，改用不跳 2 格的路線重算`);
        exact = await planAndWalk(bot, new GoalBlock(x, y, z), isActive, { noJump2 });
        if (!isActive()) return;
    }

    if (!exact.ok) {
        // ② 目標格本身算不出來（例如踏板、裝置旁邊、樓梯上有天花板）：先走到旁邊 2 格內，最後一小段直走
        console.log(`🚶 [任務步驟] 算不出站到那一格的路線（${exact.reason}），改走到旁邊 ${TASK_CONFIG.nearRange} 格內`);
        const near = await planAndWalk(bot, new GoalNear(x, y, z, TASK_CONFIG.nearRange), isActive, { noJump2 });
        if (!isActive()) return;
        // 照路線走卻卡住了，但人已經在目標附近：交給下面的直走（被擋會按住跳躍，有跳躍提升就跳得上 2 格）
        const closeEnough = !near.ok && horizontalDistance(bot, x, z) <= TASK_CONFIG.straightWalkMaxDistance;
        if (!near.ok && !closeEnough) {
            // 走不到（例如要跳 2 格高）：准飛的話不管距離都飛上去試試
            if (await tryFly(bot, x, y, z, isActive, '')) return;
            if (!isActive()) return;
            throw new Error(`從 ${hereText} 算不出到 (${x}, ${y}, ${z}) 的路線（${near.reason}），BOT 沒有移動。`
                + `${near.closest ? `最接近只能到 ${near.closest}，` : ''}請在中間加一個 goto 中繼點（站上去私訊 here）。${movementInfo(bot, x, y, z)}`);
        }
        // ③ 已經在旁邊了：物理引擎會自動踏上樓梯、半磚
        if (closeEnough) console.log(`🚶 [任務步驟] 照路線走卡住了（${near.reason}），離目標很近，改用直走`);
        if (!isOnBlock(bot, x, y, z) && !(await walkStraightTo(bot, x, y, z, isActive))) {
            if (!isActive()) return;
            if (await tryFly(bot, x, y, z, isActive, '')) return;
            if (!isActive()) return;
            throw new Error(`走到 (${x}, ${y}, ${z}) 旁邊了，但最後一段被擋住，停在 ${positionText(bot)}。${movementInfo(bot, x, y, z)}`);
        }
    }
    await centerOnBlock(bot, x, z, isActive);
}

/**
 * goto 寫了 near：走到離 (x, y, z) near 格內就好，不站正中央、不檢查那格站不站得上去。
 * 照路線走到一半卡住，但已經在 near + 2 格內也算到了（只是要往那個方向靠近）。
 */
async function approach(bot, [x, y, z], range, isActive, hereText) {
    const target = new Vec3(x + 0.5, y, z + 0.5);
    if (bot.entity.position.distanceTo(target) <= range) {
        console.log(`🚶 [任務步驟] 已經在 (${x}, ${y}, ${z}) ${range} 格內了，不用走`);
        return;
    }
    const walk = await planAndWalk(bot, new GoalNear(x, y, z, range), isActive);
    if (!isActive()) return;
    const left = Math.round(bot.entity.position.distanceTo(target) * 10) / 10;
    if (walk.ok) {
        console.log(`🚶 [任務步驟] 走到 (${x}, ${y}, ${z}) 附近了（差 ${left} 格），停在 ${positionText(bot)}`);
        return;
    }
    if (left <= range + 2) {
        console.log(`🚶 [任務步驟] 往 (${x}, ${y}, ${z}) 走到一半卡住（${walk.reason}），但只差 ${left} 格，算到了，停在 ${positionText(bot)}`);
        return;
    }
    throw new Error(`從 ${hereText} 往 (${x}, ${y}, ${z}) 靠近失敗（${walk.reason}），停在 ${positionText(bot)}，還差 ${left} 格。`
        + `${walk.closest ? `最接近只能到 ${walk.closest}，` : ''}請在中間加一個 goto 中繼點（站上去私訊 here）`);
}

/**
 * 准飛就飛到 (x, y, z) 落地並站到中央。飛成功回傳 true；不准飛或飛不成回傳 false（印出原因）。
 * @param {string} fallbackText 飛不成之後要做什麼（印在原因後面）
 */
async function tryFly(bot, x, y, z, isActive, fallbackText) {
    lastFlightFailure = null;
    if (!canFly(bot)) return false;
    const flight = await flyTo(bot, new Vec3(x + 0.5, y, z + 0.5), isActive);
    if (!isActive()) return false;
    if (flight.ok && isOnBlock(bot, x, y, z)) {
        // 落地後再看一下：伺服器可能過一會兒才把 BOT 拉回去（不准飛的地方）
        const pulled = await watchPullBack(bot, FLIGHT_CONFIG.confirmMs, isActive);
        if (!isActive()) return false;
        if (pulled || !isOnBlock(bot, x, y, z)) {
            lastFlightFailure = `飛到了，但伺服器之後把 BOT 拉回 ${positionText(bot)}（這裡可能不准飛）`;
            console.log(`🕊️ [任務步驟] ${lastFlightFailure}${fallbackText ? `，${fallbackText}` : ''}`);
            return false;
        }
    }
    if (flight.ok && isOnBlock(bot, x, y, z)) {
        console.log(`🕊️ [任務步驟] 飛到 (${x}, ${y}, ${z}) 了`);
        await centerOnBlock(bot, x, z, isActive);
        return true;
    }
    lastFlightFailure = flight.ok ? `落地位置不對，停在 ${positionText(bot)}` : flight.reason;
    console.log(`🕊️ [任務步驟] 飛不過去（${lastFlightFailure}）${fallbackText ? `，${fallbackText}` : ''}`);
    return false;
}

/** 等 ms 毫秒，看伺服器有沒有把 BOT 拉走（forcedMove）。有回傳 true。 */
async function watchPullBack(bot, ms, isActive = () => true) {
    let pulled = false;
    const onForcedMove = () => { pulled = true; };
    bot.on('forcedMove', onForcedMove);
    try {
        const until = Date.now() + ms;
        while (!pulled && isActive() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
    }
    return pulled;
}

let lastFlightFailure = null; // 上一次 tryFly 飛不成的原因，放進錯誤訊息
let lastStraightWalk = null;  // 上一次直走的紀錄（跳幾次、最高多高、被拉回幾次），放進錯誤訊息

/**
 * 走不到時附上的狀態：要往上多高、身上有沒有跳躍提升、伺服器准不准飛、飛不成的原因，
 * 還有 BOT 和目標那兩直排的方塊（從 BOT 腳下到頭頂上 4 格），方便判斷是什麼擋住。
 */
function movementInfo(bot, x, y, z) {
    const rise = y - bot.entity.position.y;
    const level = jumpBoostLevel(bot);
    const feet = bot.entity.position.floored();
    const column = (cx, cz) => {
        const names = [];
        for (let dy = -1; dy <= 4; dy++) {
            const block = bot.blockAt(new Vec3(cx, feet.y + dy, cz));
            names.push(`${feet.y + dy}:${block ? (block.name === 'air' ? '空' : block.name) : '?'}`);
        }
        return names.join(' ');
    };
    // 伺服器設定的跳躍力量（1.20.5 以後才有這個屬性，原版 0.42；1.20.4 連線看不到）
    const attributes = (bot.entity && bot.entity.attributes) || {};
    const jumpKey = Object.keys(attributes).find((key) => /jump/i.test(key));
    const jumpText = jumpKey ? `跳躍力量 ${attributes[jumpKey].value}；` : '';
    const walk = lastStraightWalk;
    const walkText = walk ? `直走時按了 ${walk.jumps} 次跳、最高跳起 ${(walk.maxY - walk.startY).toFixed(2)} 格、被伺服器拉回 ${walk.pulledBack} 次；` : '';
    return `（連線版本 ${bot.version}；目標比 BOT 高 ${rise.toFixed(1)} 格；跳躍提升：${level > 0 ? `${level} 級` : '沒有'}；${jumpText}${walkText}`
        + `${canFly(bot) ? `伺服器准飛${lastFlightFailure ? `，但飛不成：${lastFlightFailure}` : ''}` : '伺服器沒開放飛行'}）`
        + ` BOT 這排 (${feet.x}, ${feet.z})：${column(feet.x, feet.z)}`
        + `；目標這排 (${x}, ${z})：${column(x, z)}`;
}

function createMovements(bot, { noJump2 = false, wild = false } = {}) {
    const movements = new TaskMovements(bot); // 有跳躍提升 II 時會規劃往上跳 2 格（noJump2 就不跳）
    movements.allowJumpUp2 = !noJump2;
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.canOpenDoors = true; // 走位常要穿過門或柵欄門
    if (wild) applyWild(movements, bot); // rtp 到荒野搞破壞：可以挖、墊，避開虛空和岩漿
    return movements;
}

/**
 * 先算出完整路線（不移動），算得出來才交給 pathfinder 走。
 * 計算分很多小段，每段之間讓出事件迴圈，避免卡住連線（保持連線的封包要能照常收送）。
 * @param {{thinkTimeoutMs?: number, noJump2?: boolean}} [options] thinkTimeoutMs：最多算多久（預設 gotoThinkTimeoutMs）；
 *   noJump2：不規劃「往上跳 2 格」
 * @returns {Promise<{ok: boolean, planned?: boolean, reason?: string, closest?: string}>}
 *   planned：路線有算出來（false 代表連路線都沒有，還沒開始走）
 */
async function planAndWalk(bot, goal, isActive, { thinkTimeoutMs = TASK_CONFIG.gotoThinkTimeoutMs, noJump2 = false, wild = false } = {}) {
    const movements = createMovements(bot, { noJump2, wild });
    bot.pathfinder.setMovements(movements);
    const previousThinkTimeout = bot.pathfinder.thinkTimeout;
    try {
        let result = null;
        const planner = bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: thinkTimeoutMs });
        for (const step of planner) {
            result = step.result;
            if (!isActive()) return { ok: false, reason: '已停止' };
            if (result.status === 'partial') await new Promise((resolve) => setImmediate(resolve));
        }
        if (!result || result.status !== 'success') {
            const last = result && result.path.length > 0 ? result.path[result.path.length - 1] : null;
            const reason = result && result.status === 'timeout' ? `${thinkTimeoutMs / 1000} 秒內算不完` : '沒有可以走的路';
            return { ok: false, planned: false, reason, closest: last ? `(${Math.floor(last.x)}, ${Math.floor(last.y)}, ${Math.floor(last.z)})` : null };
        }

        // 路線存在才開始走（goto 會重新算一次）
        bot.pathfinder.thinkTimeout = TASK_CONFIG.gotoThinkTimeoutMs;
        await withTimeout(watchProgress(bot, bot.pathfinder.goto(goal)), TASK_CONFIG.gotoTimeoutMs, 'GotoTimeout');
        return { ok: true, planned: true };
    } catch (err) {
        haltBot(bot);
        return { ok: false, planned: true, reason: errorMessage(err) };
    } finally {
        bot.pathfinder.thinkTimeout = previousThinkTimeout;
        bot.pathfinder.setMovements(safeMovements(bot)); // 還原成不挖不墊的預設（不是原廠設定）
    }
}

/**
 * pathfinder 走路時卡住（例如路線要跳 2 格，但實際跳不上去）不會報錯，只會站著每 3.5 秒重算一次，
 * 一直到 gotoTimeoutMs 才放棄。這裡盯著位置：pathStuckMs 內水平移動不到 pathStuckDistance 格就停下丟錯，
 * 讓後面的「走到旁邊再直走」「改用飛的」早點接手。只看水平：在水裡會一直上下浮動，不算有在走。
 */
function watchProgress(bot, walking) {
    let timer = null;
    const stuck = new Promise((resolve, reject) => {
        let checkpoint = bot.entity.position.clone();
        let movedAt = Date.now();
        timer = setInterval(() => {
            const p = bot.entity.position;
            if (Math.hypot(p.x - checkpoint.x, p.z - checkpoint.z) >= TASK_CONFIG.pathStuckDistance
                || Math.abs(p.y - checkpoint.y) >= TASK_CONFIG.pathStuckClimb) {
                checkpoint = bot.entity.position.clone();
                movedAt = Date.now();
            } else if (Date.now() - movedAt >= TASK_CONFIG.pathStuckMs) {
                bot.pathfinder.stop();
                reject(new Error(`照路線走卻卡在 ${positionText(bot)} 超過 ${TASK_CONFIG.pathStuckMs / 1000} 秒`));
            }
        }, 250);
    });
    return Promise.race([walking, stuck]).finally(() => clearInterval(timer));
}

/**
 * 身體還踩在那一格上就算（玩家寬 0.6 格，離中心 0.75 格內身體都還壓在那一格）。
 * 不能用 Math.floor 判斷：站在 -1984.15 時腳的整數座標是 -1985，但人其實還在 -1984 那格上。
 */
function isOnBlock(bot, x, y, z) {
    const position = bot.entity.position;
    return Math.abs(position.x - (x + 0.5)) < 0.75
        && Math.abs(position.z - (z + 0.5)) < 0.75
        && Math.abs(position.y - y) < 1;
}

/**
 * 比 isOnBlock 嚴格：腳的中心要在那格正中央 tolerance 格內。踏板類裝置用這個，
 * 偏到格子邊緣時伺服器（或插件）可能已經判定人不在那一格，要站回中央。
 */
function isCenteredOn(bot, x, y, z, tolerance = 0.35) {
    const position = bot.entity.position;
    return Math.abs(position.x - (x + 0.5)) < tolerance
        && Math.abs(position.z - (z + 0.5)) < tolerance
        && Math.abs(position.y - y) < 1;
}

/**
 * goto 的座標是「腳所在的那格」。常見錯誤是填成腳下方塊（F3 的 Targeted Block），
 * 目標格變成實心方塊，pathfinder 只會回 No path。區塊已載入時先檢查，給看得懂的錯誤。
 */
function checkStandable(bot, x, y, z) {
    const feet = bot.blockAt(new Vec3(x, y, z));
    const head = bot.blockAt(new Vec3(x, y + 1, z));
    const ground = bot.blockAt(new Vec3(x, y - 1, z));
    if (!feet || !head || !ground) return; // 區塊還沒載入，交給 pathfinder

    const isSolid = (block) => block.boundingBox === 'block';
    // 下半磚、地毯、雪片這類矮方塊（頂端在半格以下）：站上去腳還在這一格裡，here 給的就是這格，站得上去
    const top = blockTop(feet);
    if (isSolid(feet) && top <= 0.5) {
        if (isSolid(head)) throw new Error(`目標 (${x}, ${y}, ${z}) 頭上是 ${head.name}，站不進去`);
        const above = bot.blockAt(new Vec3(x, y + 2, z));
        if (top > 0 && above && isSolid(above)) throw new Error(`目標 (${x}, ${y}, ${z}) 站在 ${feet.name} 上面，頭會撞到 ${above.name}，站不進去`);
        return;
    }
    if (isSolid(feet)) {
        throw new Error(`目標 (${x}, ${y}, ${z}) 是實心方塊（${feet.name}），座標要填腳站的那格，可以試 y = ${y + 1}，或站上去私訊 here`);
    }
    if (isSolid(head)) {
        throw new Error(`目標 (${x}, ${y}, ${z}) 頭上是 ${head.name}，站不進去`);
    }
    if (ground.name === 'air' || ground.name === 'cave_air') {
        console.log(`⚠️ [任務步驟] 目標 (${x}, ${y}, ${z}) 腳下是空氣，確認座標是否正確`);
    }
}

/** 方塊頂端的高度（0～1）：空氣 0、下半磚 0.5、整塊 1；沒有形狀資料當整塊。 */
function blockTop(block) {
    if (!block || block.boundingBox !== 'block') return 0;
    const shapes = Array.isArray(block.shapes) && block.shapes.length > 0 ? block.shapes : [[0, 0, 0, 1, 1, 1]];
    return Math.max(...shapes.map((shape) => shape[4]));
}

function horizontalDistance(bot, x, z) {
    const position = bot.entity.position;
    return Math.hypot(x + 0.5 - position.x, z + 0.5 - position.z);
}

/**
 * 面向目標直接往前走：樓梯、半磚由物理引擎自動踏上，卡住時跳一下。
 * @returns {Promise<boolean>} 是否走到目標那一格
 */
async function walkStraightTo(bot, x, y, z, isActive, { quiet = false } = {}) {
    if (!quiet) console.log(`🚶 [任務步驟] 最後一段改為直接走向 (${x}, ${y}, ${z})`);
    const deadline = Date.now() + TASK_CONFIG.directWalkTimeoutMs;
    let lastDistance = horizontalDistance(bot, x, z);
    let stuckTicks = 0;
    // 一段時間內離目標沒有變近，就是被牆擋住了：直接放棄，不要一直撞
    let bestDistance = horizontalDistance(bot, x, z);
    let lastImprovedAt = Date.now();
    // 記下跳了幾次、最高跳到哪、有沒有被伺服器拉回，失敗時放進錯誤訊息
    const report = { startY: bot.entity.position.y, maxY: bot.entity.position.y, jumps: 0, pulledBack: 0 };
    lastStraightWalk = report;
    const onForcedMove = () => { report.pulledBack += 1; };
    bot.on('forcedMove', onForcedMove);

    try {
        while (isActive() && Date.now() < deadline) {
            const position = bot.entity.position;
            const dx = x + 0.5 - position.x;
            const dz = z + 0.5 - position.z;
            const distance = Math.hypot(dx, dz);
            if (distance < 0.4 && Math.abs(position.y - y) < 1) {
                return true;
            }
            if (distance < bestDistance - 0.1) {
                bestDistance = distance;
                lastImprovedAt = Date.now();
            } else if (Date.now() - lastImprovedAt > TASK_CONFIG.directWalkStuckMs) {
                console.log(`⚠️ [任務步驟] 直走被擋住，離目標還有 ${distance.toFixed(1)} 格`);
                return false;
            }

            await bot.look(Math.atan2(-dx, -dz), 0, true);
            bot.setControlState('forward', true);

            // 每 tick 離目標幾乎沒有變近，就是被擋住了，按住跳躍直到真的變近
            //（看「離目標的水平距離」：跳起來往上動、斜著頂牆往旁邊滑都不算前進，
            //  不然會一直判定「有在動」而不跳，或跳到一半就放開，跳躍提升也跳不上 2 格）
            const closer = lastDistance - distance;
            stuckTicks = closer < 0.02 ? stuckTicks + 1 : 0;
            const jump = stuckTicks >= 5;
            if (jump && !bot.controlState.jump) report.jumps += 1;
            bot.setControlState('jump', jump);
            lastDistance = distance;
            report.maxY = Math.max(report.maxY, position.y);
            await bot.waitForTicks(1);
        }
        return false;
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
    }
}

/** pathfinder 只保證站在那一格，這裡蹲著小步走到正中央。 */
async function centerOnBlock(bot, x, z, isActive) {
    const target = new Vec3(x + 0.5, 0, z + 0.5);
    bot.setControlState('sneak', true);
    try {
        for (let i = 0; i < 40 && isActive(); i++) {
            const position = bot.entity.position;
            const dx = target.x - position.x;
            const dz = target.z - position.z;
            if (Math.hypot(dx, dz) < 0.15) break;
            await bot.look(Math.atan2(-dx, -dz), bot.entity.pitch, true);
            bot.setControlState('forward', true);
            await bot.waitForTicks(1);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
}

/**
 * 被擠離幾格內的定點時，直接踏回去並站到正中央（不用 pathfinder，避免它繞遠路）。
 * @returns {Promise<boolean>} 是否回到那一格
 */
async function stepOnto(bot, [x, y, z], isActive) {
    if (isOnBlock(bot, x, y, z)) {
        await centerOnBlock(bot, x, z, isActive);
        return true;
    }
    if (horizontalDistance(bot, x, z) > TASK_CONFIG.stepBackMaxDistance) return false;
    if (!(await walkStraightTo(bot, x, y, z, isActive))) return false;
    await centerOnBlock(bot, x, z, isActive);
    return isOnBlock(bot, x, y, z);
}

async function face(bot, [yawDeg, pitchDeg]) {
    const { yaw, pitch } = fromMinecraftAngles(yawDeg, pitchDeg);
    await bot.look(yaw, pitch, true);
    console.log(`🧭 [任務步驟] 面向 ${yawDeg} / ${pitchDeg}`);
}

module.exports = { goToBlock, face, planAndWalk, watchProgress, stepOnto, isOnBlock, isCenteredOn, walkStraightTo, checkStandable };
