// 骨粉催熟：站在定點（裝置會自動把骨粉噴給 BOT），拿骨粉右鍵夠得到的樹苗，直到任務系統叫停。
// 不會為了找樹苗而離開定點：離開就拿不到骨粉。被擠開時才走回去。
const { Vec3 } = require('vec3');
const { goals: { GoalBlock }, Movements } = require('mineflayer-pathfinder');
const { sleep, errorMessage } = require('../core/utils');

const BONEMEAL_CONFIG = {
    reach: 4.5,             // 站著不動能點到的距離（從眼睛算）
    useEveryMs: 250,        // 每次右鍵的間隔，太快可能被伺服器當成作弊
    waitMs: 1000,           // 沒骨粉或沒樹苗時，隔多久再看
    maxDriftBlocks: 1.5,    // 被擠離定點超過這個距離才走回去
    reportEveryMs: 30000
};

const BONE_MEAL = 'bone_meal';

let generation = 0;
let running = false;

/**
 * 要催熟的方塊種類。true = 所有樹苗（含紅樹林胎生苗）；陣列 = 指定方塊名稱。名稱有誤回傳 null。
 * @param {object} registry
 * @param {true|string[]} blocks
 * @returns {object[]|null}
 */
function resolveBonemealBlocks(registry, blocks) {
    if (blocks === true) {
        return registry.blocksArray.filter((block) => block.name.endsWith('_sapling') || block.name === 'mangrove_propagule');
    }
    if (!Array.isArray(blocks) || blocks.length === 0) return null;
    const types = blocks.map((name) => registry.blocksByName[name]);
    return types.every(Boolean) ? types : null;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{blocks?: true|string[], standAt?: number[]|null}} options
 *   blocks：要催熟的方塊，預設所有樹苗；standAt：定點（上一個 goto），被擠開時走回去
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startBonemealLoop(bot, { blocks = true, standAt = null } = {}) {
    stopBonemealLoop();
    const types = resolveBonemealBlocks(bot.registry, blocks);
    if (!types || types.length === 0) {
        console.log(`❌ [骨粉催熟] 方塊名稱有誤：${JSON.stringify(blocks)}`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    const label = blocks === true ? '樹苗' : blocks.join('、');
    console.log(`🌳 [骨粉催熟] 開始用骨粉催熟附近的${label}`);

    bonemealLoop(bot, { ids: types.map((type) => type.id), standAt }, isActive)
        .catch((err) => console.error('❌ [骨粉催熟] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopBonemealLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [骨粉催熟] 已停止。');
}

async function bonemealLoop(bot, { ids, standAt }, isActive) {
    const standPos = standAt && new Vec3(standAt[0] + 0.5, standAt[1], standAt[2] + 0.5);
    let used = 0;
    let lastReportAt = Date.now();
    let waitingFor = ''; // 同一種等待只印一次

    const wait = async (reason) => {
        if (waitingFor !== reason) console.log(`⏳ [骨粉催熟] ${reason}`);
        waitingFor = reason;
        await sleep(BONEMEAL_CONFIG.waitMs);
    };

    while (isActive()) {
        if (Date.now() - lastReportAt >= BONEMEAL_CONFIG.reportEveryMs) {
            console.log(`📊 [骨粉催熟] 已使用骨粉 ${used} 次`);
            lastReportAt = Date.now();
        }

        if (standPos && bot.entity.position.distanceTo(standPos) > BONEMEAL_CONFIG.maxDriftBlocks) {
            walkBack(bot, standAt);
            await wait('被擠離定點，走回去...');
            continue;
        }

        const boneMeal = bot.inventory.items().find((item) => item.name === BONE_MEAL);
        if (!boneMeal) {
            await wait('身上沒有骨粉，等裝置補給...');
            continue;
        }

        const target = findBonemealTarget(bot, ids);
        if (!target) {
            await wait('附近夠得到的地方沒有樹苗，等待中...');
            continue;
        }

        waitingFor = '';
        try {
            if (!bot.heldItem || bot.heldItem.name !== BONE_MEAL) await bot.equip(boneMeal, 'hand');
            await bot.activateBlock(target);
            used += 1;
        } catch (err) {
            if (!isActive()) return;
            console.log(`⚠️ [骨粉催熟] 右鍵 ${target.name} 失敗：${errorMessage(err)}`);
        }
        await sleep(BONEMEAL_CONFIG.useEveryMs);
    }
}

function canReach(bot, block) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    return eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= BONEMEAL_CONFIG.reach;
}

/** 站著不動夠得到的最近一棵樹苗。 */
function findBonemealTarget(bot, ids) {
    const feet = bot.entity.position;
    return bot.findBlocks({ matching: ids, maxDistance: Math.ceil(BONEMEAL_CONFIG.reach) + 2, count: 64 })
        .map((position) => bot.blockAt(position))
        .filter((block) => block && canReach(bot, block))
        .sort((a, b) => a.position.distanceTo(feet) - b.position.distanceTo(feet))[0] || null;
}

function walkBack(bot, [x, y, z]) {
    if (bot.pathfinder.isMoving()) return;
    const movements = new Movements(bot);
    movements.canDig = false;
    bot.pathfinder.setMovements(movements);
    bot.pathfinder.setGoal(new GoalBlock(x, y, z));
}

module.exports = { startBonemealLoop, stopBonemealLoop, resolveBonemealBlocks, findBonemealTarget };
