// 範圍採收：在起點附近找指定方塊，夠得到就採，夠不到就走過去再採，直到任務系統叫停。
// 適合一大片、位置不固定的作物（例如歌萊株）；固定一格的骨粉流用 farmingModule。
const { goals: { GoalNear }, Movements } = require('mineflayer-pathfinder');
const { sleep, withTimeout, haltBot, errorMessage } = require('../core/utils');

const HARVEST_CONFIG = {
    reach: 4.5,             // 不用移動就能採的距離（從眼睛算）
    maxReachHeight: 4,      // 比腳高出這麼多的方塊，走過去也採不到，不列入要走過去的目標
    gotoTimeoutMs: 15000,
    digTimeoutMs: 5000,
    idleWaitMs: 1000,       // 範圍內沒東西可採時，隔多久再找
    skipMs: 60000,          // 走不到的方塊先略過這麼久
    rejectCheckTicks: 10,   // 採完等這麼久再確認方塊是否真的不見
    rejectedSkipMs: 300000, // 被伺服器擋下（方塊又長回來）的格子略過這麼久
    fixedRetryMs: 1000,     // 定點採集（fixed）：擋下或失敗的格子只略過這麼久，先輪別格，很快再試
    reportEveryMs: 30000
};

let generation = 0;
let running = false;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{blocks: string[], radius?: number, mature?: boolean, notOn?: string[], fixed?: boolean}} options
 *   blocks：要採的方塊名稱；radius：以起點為中心的搜尋半徑；mature：只採 age 已到最大值的方塊（沒有 age 的方塊不受影響）；
 *   notOn：長在這些方塊上的不採（例如歌萊的根部長在終界石上，公共農田不准採）；
 *   fixed：定點採集，只採站著就夠得到的，不走動；被伺服器擋下也不等 5 分鐘，很快就再試
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startHarvestLoop(bot, { blocks, radius = 12, mature = false, notOn = [], fixed = false }) {
    stopHarvestLoop();
    const blockTypes = (blocks || []).map((name) => bot.registry.blocksByName[name]).filter(Boolean);
    if (blockTypes.length === 0 || blockTypes.length !== blocks.length) {
        console.log(`❌ [範圍採收] 方塊名稱有誤：${JSON.stringify(blocks)}`);
        return false;
    }
    if (!notOn.every((name) => bot.registry.blocksByName[name])) {
        console.log(`❌ [範圍採收] notOn 方塊名稱有誤：${JSON.stringify(notOn)}`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    const origin = bot.entity.position.floored();
    console.log(fixed
        ? `🌱 [定點採集] 站在 (${origin.x}, ${origin.y}, ${origin.z}) 採收夠得到的 ${blocks.join('、')}，不走動`
        : `🌱 [範圍採收] 開始採收 ${blocks.join('、')}，以 (${origin.x}, ${origin.y}, ${origin.z}) 為中心半徑 ${radius} 格`);

    harvestLoop(bot, { blockTypes, radius, mature, notOn: new Set(notOn), origin, fixed }, isActive)
        .catch((err) => console.error('❌ [範圍採收] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopHarvestLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [範圍採收] 已停止。');
}

/** age 屬性到最大值才算成熟；方塊沒有 age 屬性時一律算成熟。 */
function isMature(block, registry) {
    const rawAge = block.getProperties().age;
    if (rawAge === undefined) return true;
    const age = Number(rawAge); // 方塊屬性值是字串，例如 '5'
    const blockInfo = registry.blocks[block.type];
    const ageState = blockInfo && (blockInfo.states || []).find((state) => state.name === 'age');
    return !ageState || age >= ageState.num_values - 1;
}

async function harvestLoop(bot, { blockTypes, radius, mature, notOn, origin, fixed }, isActive) {
    const ids = blockTypes.map((type) => type.id);
    const skipped = new Map(); // "x,y,z" → 略過到什麼時候
    let harvested = 0;
    let lastReportAt = Date.now();

    while (isActive()) {
        if (Date.now() - lastReportAt >= HARVEST_CONFIG.reportEveryMs) {
            console.log(`📊 [範圍採收] 已採 ${harvested} 格`);
            lastReportAt = Date.now();
        }

        const target = findTarget(bot, { ids, radius, mature, notOn, origin, skipped, fixed });
        if (!target) {
            await sleep(HARVEST_CONFIG.idleWaitMs);
            continue;
        }

        const key = target.position.toString();
        try {
            if (!canReach(bot, target)) {
                if (fixed) continue; // 定點採集不走動（findTarget 已只挑夠得到的，這裡是保險）
                await walkNear(bot, target);
                if (!isActive()) return;
                if (!canReach(bot, target)) throw new Error('走到旁邊還是夠不到');
            }
            const current = bot.blockAt(target.position);
            if (!current || !ids.includes(current.type)) continue; // 已經被別人採走或連帶掉落
            await withTimeout(bot.dig(current, true), HARVEST_CONFIG.digTimeoutMs, 'DigTimeout');

            // 伺服器不准採時（例如公共農田的根部），方塊會被放回去；不確認的話會一直重採同一格
            await bot.waitForTicks(HARVEST_CONFIG.rejectCheckTicks);
            const after = bot.blockAt(target.position);
            if (after && after.type === current.type) {
                if (fixed) {
                    skipped.set(key, Date.now() + HARVEST_CONFIG.fixedRetryMs);
                    console.log(`🚫 [定點採集] (${key}) ${current.name} 被伺服器擋下，先換別格，等等再試`);
                } else {
                    skipped.set(key, Date.now() + HARVEST_CONFIG.rejectedSkipMs);
                    console.log(`🚫 [範圍採收] (${key}) ${current.name} 被伺服器擋下，5 分鐘內不再採這格`);
                }
                continue;
            }
            harvested += 1;
        } catch (err) {
            haltBot(bot);
            if (!isActive()) return;
            skipped.set(key, Date.now() + (fixed ? HARVEST_CONFIG.fixedRetryMs : HARVEST_CONFIG.skipMs));
            console.log(`⚠️ [範圍採收] 略過 (${key})：${errorMessage(err)}`);
        }
    }
}

function canReach(bot, block) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    return eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= HARVEST_CONFIG.reach;
}

/** 腳下方塊是否在 notOn 清單裡。 */
function isOnExcludedBlock(bot, block, notOn) {
    if (notOn.size === 0) return false;
    const below = bot.blockAt(block.position.offset(0, -1, 0));
    return Boolean(below) && notOn.has(below.name);
}

/**
 * 先採夠得到的，再找走過去採得到的。同一批由高往低採：
 * 歌萊這類一整株的作物，先採低處會把上面還沒成熟的部分一起弄掉，公共農田會擋下。
 */
function findTarget(bot, { ids, radius, mature, notOn, origin, skipped, fixed = false }) {
    const now = Date.now();
    const positions = bot.findBlocks({ matching: ids, point: origin, maxDistance: radius, count: 256 });
    const candidates = positions
        .filter((position) => (skipped.get(position.toString()) ?? 0) <= now)
        .map((position) => bot.blockAt(position))
        .filter((block) => block
            && (!mature || isMature(block, bot.registry))
            && !isOnExcludedBlock(bot, block, notOn));

    const reachable = candidates.filter((block) => canReach(bot, block));
    const pool = reachable.length > 0 || fixed
        ? reachable
        : candidates.filter((block) => block.position.y - bot.entity.position.y <= HARVEST_CONFIG.maxReachHeight);

    const feet = bot.entity.position;
    pool.sort((a, b) => (b.position.y - a.position.y) || (a.position.distanceTo(feet) - b.position.distanceTo(feet)));
    return pool[0] || null;
}

async function walkNear(bot, block) {
    const movements = new Movements(bot);
    movements.canDig = false; // 不能挖：別把農場結構挖壞
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(movements);
    try {
        const { x, y, z } = block.position;
        await withTimeout(bot.pathfinder.goto(new GoalNear(x, y, z, 3)), HARVEST_CONFIG.gotoTimeoutMs, 'GotoTimeout');
    } finally {
        bot.pathfinder.setMovements(new Movements(bot));
    }
}

module.exports = { startHarvestLoop, stopHarvestLoop, isMature, findTarget };
