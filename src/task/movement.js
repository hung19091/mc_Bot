// 任務走位：goto 走到指定格並站到正中央；face 轉向 F3 角度。
const { Vec3 } = require('vec3');
const { goals: { GoalBlock, GoalNear }, Movements } = require('mineflayer-pathfinder');
const { withTimeout, haltBot, errorMessage, fromMinecraftAngles } = require('../core/utils');
const { TASK_CONFIG, positionText } = require('./shared');

async function goToBlock(bot, [x, y, z], isActive) {
    const hereText = positionText(bot);
    const distance = Math.round(bot.entity.position.distanceTo(new Vec3(x + 0.5, y, z + 0.5)));
    console.log(`🚶 [任務步驟] 從 ${hereText} 走到 (${x}, ${y}, ${z})，距離 ${distance} 格`);

    // 太遠代表前面的傳送沒成功，路徑也算不出來，直接回報位置比較好查
    if (distance > TASK_CONFIG.gotoMaxDistance) {
        throw new Error(`目前在 ${hereText}，離目標還有 ${distance} 格，前面的傳送可能沒成功`);
    }

    checkStandable(bot, x, y, z);

    // ① 尋路到那一格
    let pathError = await pathTo(bot, new GoalBlock(x, y, z));
    if (pathError && isActive()) {
        // ② 目標格本身算不出來（例如踏板、裝置旁邊、樓梯上有天花板），先繞到旁邊 2 格內，
        //    讓 pathfinder 負責繞開牆壁；最後一小段才直走
        console.log(`🚶 [任務步驟] 到不了那一格（${errorMessage(pathError)}），先走到旁邊`);
        const nearError = await pathTo(bot, new GoalNear(x, y, z, TASK_CONFIG.nearRange));
        if (nearError) console.log(`⚠️ [任務步驟] 走到旁邊也失敗：${errorMessage(nearError)}`);
    }
    if (!isActive()) return;

    if (pathError && !isOnBlock(bot, x, y, z)) {
        // ③ 近距離直走：物理引擎會自動踏上樓梯、半磚
        const remaining = horizontalDistance(bot, x, z);
        const reached = remaining <= TASK_CONFIG.directWalkMaxDistance
            && await walkStraightTo(bot, x, y, z, isActive);
        if (!isActive()) return;
        if (!reached) {
            throw new Error(`從 ${hereText} 走不到 (${x}, ${y}, ${z})，停在 ${positionText(bot)}：${errorMessage(pathError)}`);
        }
    }
    await centerOnBlock(bot, x, z, isActive);
}

/**
 * 用 pathfinder 走到目標：不准挖、不准疊方塊、可以開門。
 * @returns {Promise<Error|null>} 失敗時回傳錯誤
 */
async function pathTo(bot, goal) {
    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.canOpenDoors = true; // 走位常要穿過門或柵欄門
    bot.pathfinder.setMovements(movements);
    const previousThinkTimeout = bot.pathfinder.thinkTimeout;
    bot.pathfinder.thinkTimeout = TASK_CONFIG.gotoThinkTimeoutMs;
    try {
        await withTimeout(bot.pathfinder.goto(goal), TASK_CONFIG.gotoTimeoutMs, 'GotoTimeout');
        return null;
    } catch (err) {
        haltBot(bot);
        return err;
    } finally {
        bot.pathfinder.thinkTimeout = previousThinkTimeout;
        bot.pathfinder.setMovements(new Movements(bot));
    }
}

function isOnBlock(bot, x, y, z) {
    const position = bot.entity.position;
    return Math.floor(position.x) === x && Math.floor(position.z) === z && Math.abs(position.y - y) < 1;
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

function horizontalDistance(bot, x, z) {
    const position = bot.entity.position;
    return Math.hypot(x + 0.5 - position.x, z + 0.5 - position.z);
}

/**
 * 面向目標直接往前走：樓梯、半磚由物理引擎自動踏上，卡住時跳一下。
 * @returns {Promise<boolean>} 是否走到目標那一格
 */
async function walkStraightTo(bot, x, y, z, isActive) {
    console.log(`🚶 [任務步驟] 最後一段改為直接走向 (${x}, ${y}, ${z})`);
    const deadline = Date.now() + TASK_CONFIG.directWalkTimeoutMs;
    let lastPosition = bot.entity.position.clone();
    let stuckTicks = 0;
    // 一段時間內離目標沒有變近，就是被牆擋住了：直接放棄，不要一直撞
    let bestDistance = horizontalDistance(bot, x, z);
    let lastImprovedAt = Date.now();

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

            // 每 tick 幾乎沒前進，就是被擋住了，跳一下
            stuckTicks = position.distanceTo(lastPosition) < 0.02 ? stuckTicks + 1 : 0;
            bot.setControlState('jump', stuckTicks >= 5);
            lastPosition = position.clone();
            await bot.waitForTicks(1);
        }
        return false;
    } finally {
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

async function face(bot, [yawDeg, pitchDeg]) {
    const { yaw, pitch } = fromMinecraftAngles(yawDeg, pitchDeg);
    await bot.look(yaw, pitch, true);
    console.log(`🧭 [任務步驟] 面向 ${yawDeg} / ${pitchDeg}`);
}

module.exports = { goToBlock, face };
