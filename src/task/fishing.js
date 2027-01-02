// 定點釣魚：站在釣魚點、面向水面，拿釣竿一直拋竿、收竿，直到任務系統叫停。
// 魚上鉤的判斷有兩道，先到先算：mineflayer 的 bot.fish()（看浮標旁邊的水花粒子），
// 以及浮標實體的 biting 欄位（魚咬鉤時伺服器設成 true，不依賴粒子，伺服器關掉粒子也看得到）。
// 拋出去太久沒反應（浮標卡在方塊上、沒落進水裡）就收竿重拋。
// 沒用 face 指定方向時自動找水面：挑附近上方是空氣、四周也是水的水格轉過去拋；拋了沒反應就換下一格。
const { sleep, errorMessage, haltBot, notifyMaster } = require('../core/utils');
const { stepOnto, isOnBlock } = require('./movement');
const { NEED_TOOL_EVENT } = require('./harvest');

const FISHING_CONFIG = {
    castTimeoutMs: 60000,   // 原版魚上鉤最慢約 30 秒，超過這麼久沒反應就收竿重拋
    betweenCastsMs: 800,    // 收竿後等一下再拋，讓戰利品飛回來
    waitMs: 2000,           // 沒釣竿時，隔多久再看
    reportEveryMs: 60000,
    aimMinDistance: 2,      // 自動找水面：離 BOT 太近浮標會打到自己腳邊
    aimMaxDistance: 8,
    aimCandidates: 8,       // 最多記住幾個候選水面，拋失敗就換下一個
    lookSettleTicks: 3,     // 轉頭後等幾個 tick 再拋：轉頭要等下一個 tick 才送到伺服器，太快拋會用舊方向
    landCheckMs: 3000,      // 拋出後等這麼久檢查浮標是不是落在水裡，落在地上就收竿換位置
    bobberSearchRadius: 12  // 找自己浮標的範圍（取離 BOT 最近的那個）
};

const FISHING_ROD = 'fishing_rod';

let generation = 0;
let running = false;
let currentBot = null;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{standAt?: number[]|null, autoAim?: boolean}} [options]
 *   standAt：釣魚點（上一個 goto），被擠開時走回去；autoAim：沒指定面向，自動轉向附近的水面
 * @returns {boolean}
 */
function startFishingLoop(bot, { standAt = null, autoAim = false } = {}) {
    stopFishingLoop();
    const myGeneration = ++generation;
    running = true;
    currentBot = bot;
    const isActive = () => running && generation === myGeneration;
    console.log(`🎣 [釣魚] 開始釣魚${autoAim ? '（自動找水面）' : ''}`);

    fishingLoop(bot, { standAt, autoAim }, isActive)
        .catch((err) => console.error('❌ [釣魚] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopFishingLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    reelIn(currentBot);
    currentBot = null;
    console.log('🛑 [釣魚] 已停止。');
}

/** 浮標還在水裡就收竿（手上要是釣竿才會收，不會誤用別的東西）。 */
function reelIn(bot) {
    if (!bot || !bot.heldItem || bot.heldItem.name !== FISHING_ROD) return;
    if (!Object.values(bot.entities).some((entity) => entity && entity.name === 'fishing_bobber')) return;
    try {
        bot.activateItem();
    } catch {
        // 斷線中之類的情況，不需要處理
    }
}

async function fishingLoop(bot, { standAt, autoAim }, isActive) {
    let caught = 0;
    let targets = [];   // 自動找到的水面，第一個是目前瞄準的
    let missStreak = 0; // 連續拋空幾次
    let lastReportAt = Date.now();
    let waitingFor = '';
    let noRodNotified = false;

    const wait = async (reason) => {
        if (waitingFor !== reason) console.log(`⏳ [釣魚] ${reason}`);
        waitingFor = reason;
        await sleep(FISHING_CONFIG.waitMs);
    };

    while (isActive()) {
        if (Date.now() - lastReportAt >= FISHING_CONFIG.reportEveryMs) {
            console.log(`📊 [釣魚] 已釣起 ${caught} 次`);
            lastReportAt = Date.now();
        }

        if (standAt && !isOnBlock(bot, ...standAt)) {
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) await wait('離釣魚點太遠或被擋住，等待回到附近...');
            continue;
        }

        const rod = bot.inventory.items().find((item) => item.name === FISHING_ROD);
        if (!rod) {
            // 任務模式在跑（有人聽 NEED_TOOL_EVENT）：釣竿全壞了，這次作廢、回去重新借釣竿，從第一步重來
            if (typeof bot.listenerCount === 'function' && bot.listenerCount(NEED_TOOL_EVENT) > 0) {
                console.log(`🎣 [釣魚] 身上的釣竿全壞了（這次釣起 ${caught} 次），回去重新借釣竿`);
                bot.emit(NEED_TOOL_EVENT, { block: '釣魚', tool: FISHING_ROD, what: '釣魚要用' });
                return;
            }
            if (!noRodNotified) {
                notifyMaster(bot, '🎣 釣竿用完了（或身上沒有釣竿），釣魚任務暫停，請補釣竿給 BOT。');
                noRodNotified = true;
            }
            await wait('身上沒有釣竿，等待補給...');
            continue;
        }
        noRodNotified = false;
        waitingFor = '';

        if (autoAim && targets.length === 0) {
            targets = findWaterTargets(bot);
            if (targets.length === 0) {
                await wait(`附近 ${FISHING_CONFIG.aimMaxDistance} 格內找不到水面，請在 tasks.js 加 face 指定方向`);
                continue;
            }
            const { x, y, z } = targets[0];
            console.log(`🎯 [釣魚] 瞄準水面 (${x}, ${y}, ${z})`);
        }

        try {
            bot.clearControlStates();
            if (!bot.heldItem || bot.heldItem.name !== FISHING_ROD) await bot.equip(rod, 'hand');
            if (!isActive()) return;
            if (autoAim) await bot.lookAt(targets[0].offset(0.5, 1, 0.5), true);
            await bot.waitForTicks(FISHING_CONFIG.lookSettleTicks); // 確定伺服器已經收到新方向再拋
            if (!isActive()) return;
            if (await castOnce(bot, isActive)) {
                caught += 1;
                missStreak = 0;
            } else if (autoAim) {
                missStreak += 1;
                targets.shift(); // 這格拋不進去，換下一格；全部試過會重新找
                if (missStreak >= FISHING_CONFIG.aimCandidates) {
                    notifyMaster(bot, '🎣 自動找水面一直拋不進水裡，請在 tasks.js 加 face 指定釣魚方向。');
                    missStreak = 0;
                }
            }
        } catch (err) {
            if (!isActive()) return;
            console.log(`⚠️ [釣魚] 這一竿沒釣到：${errorMessage(err)}`);
        }
        await sleep(FISHING_CONFIG.betweenCastsMs);
    }
}

/**
 * 自動釣魚要瞄準的水面：上方是空氣（浮標要浮在水面）、四周大多也是水（不容易打到岸邊），
 * 距離在 aimMinDistance～aimMaxDistance 之間，越像水池中央、越接近 4 格越前面。
 * @returns {import('vec3').Vec3[]}
 */
function findWaterTargets(bot) {
    const water = bot.registry.blocksByName.water?.id;
    if (water === undefined) return [];
    const feet = bot.entity.position;
    const isWater = (pos) => bot.blockAt(pos)?.type === water;
    const isOpen = (pos) => ['air', 'cave_air', 'void_air'].includes(bot.blockAt(pos)?.name);
    const eye = feet.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    // 視線上有柵欄、牆之類的東西擋著，浮標會打到它掉在地上
    const isVisible = (pos) => {
        if (typeof bot.world?.raycast !== 'function') return true;
        const aim = pos.offset(0.5, 0.9, 0.5);
        const distance = eye.distanceTo(aim);
        const hit = bot.world.raycast(eye, aim.minus(eye).normalize(), distance);
        return !hit || eye.distanceTo(hit.intersect ?? hit.position.offset(0.5, 0.5, 0.5)) >= distance - 0.6;
    };

    return bot.findBlocks({ matching: water, maxDistance: FISHING_CONFIG.aimMaxDistance, count: 256 })
        .filter((pos) => isOpen(pos.offset(0, 1, 0)))
        .map((pos) => {
            const distance = Math.hypot(pos.x + 0.5 - feet.x, pos.z + 0.5 - feet.z);
            let neighbours = 0;
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
                if (isWater(pos.offset(dx, 0, dz))) neighbours += 1;
            }
            return { pos, distance, score: neighbours * 2 - Math.abs(distance - 4) };
        })
        .filter((entry) => entry.distance >= FISHING_CONFIG.aimMinDistance && entry.distance <= FISHING_CONFIG.aimMaxDistance)
        .filter((entry) => isVisible(entry.pos))
        .sort((a, b) => b.score - a.score)
        .slice(0, FISHING_CONFIG.aimCandidates)
        .map((entry) => entry.pos);
}

/** 自己的浮標：離 BOT 最近的 fishing_bobber。 */
function findOwnBobber(bot) {
    let best = null;
    let bestDistance = FISHING_CONFIG.bobberSearchRadius;
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity.name !== 'fishing_bobber') continue;
        const distance = entity.position.distanceTo(bot.entity.position);
        if (distance < bestDistance) {
            best = entity;
            bestDistance = distance;
        }
    }
    return best;
}

/** 浮標所在或正下方一點是水：浮在水面上的浮標，座標可能剛好在水面那格的上緣。 */
function isBobberInWater(bot, bobber) {
    return [0, -0.3].some((dy) => bot.blockAt(bobber.position.offset(0, dy, 0))?.name === 'water');
}

/**
 * 等浮標的 biting 欄位變成 true（魚咬鉤）。回傳 { promise, stop }。
 * 跟水花判斷是兩條獨立的路，誰先到誰收竿；收竿後浮標消失，另一條就不會再觸發。
 */
function watchBite(bot) {
    const index = bot.registry?.entitiesByName?.fishing_bobber?.metadataKeys?.indexOf('biting') ?? -1;
    if (index < 0 || typeof bot.on !== 'function') return { promise: new Promise(() => {}), stop: () => {} };
    let onUpdate = null;
    const promise = new Promise((resolve) => {
        onUpdate = (entity) => {
            if (entity?.name !== 'fishing_bobber' || entity.metadata?.[index] !== true) return;
            if (entity === findOwnBobber(bot)) resolve('bite');
        };
        bot.on('entityUpdate', onUpdate);
    });
    return { promise, stop: () => bot.removeListener('entityUpdate', onUpdate) };
}

/**
 * 拋一竿，等魚上鉤自動收竿。浮標落在地上（沒進水）或太久沒動靜就收竿。
 * @returns {Promise<boolean>} 有釣起東西回傳 true
 */
async function castOnce(bot, isActive) {
    const bite = watchBite(bot);
    const timers = [];
    const later = (ms, value) => new Promise((resolve) => timers.push(setTimeout(() => resolve(value), ms)));
    const fishing = bot.fish().then(() => true);
    fishing.catch(() => {}); // 收竿會讓 bot.fish() 以「Fishing cancelled」結束
    const landed = later(FISHING_CONFIG.landCheckMs).then(() => {
        const bobber = findOwnBobber(bot);
        if (bobber && !isBobberInWater(bot, bobber)) {
            const { x, y, z } = bobber.position;
            return { missed: `浮標落在 (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}) 的 ${bot.blockAt(bobber.position)?.name ?? '?'}，沒進水` };
        }
        return new Promise(() => {}); // 在水裡：繼續等魚
    });
    try {
        const result = await Promise.race([fishing, bite.promise, later(FISHING_CONFIG.castTimeoutMs, 'timeout'), landed]);
        if (result === true) return true; // 水花判斷：mineflayer 已經收竿
        if (result === 'bite') {
            reelIn(bot); // biting 判斷先到：自己收竿（浮標消失後 bot.fish() 會以 cancelled 結束，已忽略）
            return true;
        }
        if (isActive()) {
            console.log(result === 'timeout'
                ? '⚠️ [釣魚] 拋出去太久沒動靜，收竿重拋（浮標可能沒落進水裡，檢查 face 角度）'
                : `⚠️ [釣魚] ${result.missed}，收竿換位置`);
            reelIn(bot);
        }
        return false;
    } finally {
        timers.forEach(clearTimeout);
        bite.stop();
    }
}

module.exports = { startFishingLoop, stopFishingLoop, castOnce, findWaterTargets, FISHING_CONFIG };
