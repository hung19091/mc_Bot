// 骨粉催熟：站在定點（骨粉由裝置噴給 BOT，或事先用 take 從箱子拿），拿骨粉右鍵夠得到的樹苗或指定方塊（例如甜莓叢），直到任務系統叫停。
// 不會為了找樹苗而離開定點：離開踏板就拿不到骨粉，樹苗在斜對角也直接從定點右鍵。
// 只要離開定點那一格（被推、被長出來的樹擠開…）就立刻踏回去；死亡後由任務模式從第一步（/warp）重新來過。
const { sleep, errorMessage, haltBot, withTimeout } = require('../core/utils');
const { stepOnto, isCenteredOn } = require('./movement');

const BONEMEAL_CONFIG = {
    reach: 4.5,             // 站著不動能點到的距離（從眼睛算）
    useEveryMs: 250,        // 每次右鍵的間隔，太快可能被伺服器當成作弊
    waitMs: 1000,           // 沒骨粉或沒樹苗時，隔多久再看
    reportEveryMs: 30000,
    actionTimeoutMs: 5000,  // 換骨粉、右鍵超過這麼久沒回應就放棄這一下，避免整個迴圈卡住不再檢查位置
    centerTolerance: 0.35   // 腳的中心離踏板中央超過這麼多就站回去（再偏就可能被判定不在踏板上）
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
    let used = 0;
    let lastAction = '開始'; // 被擠開時印出來，方便判斷是誰造成的
    let offReported = false; // 每次離開定點只印一次
    let lastReportAt = Date.now();
    let waitingFor = ''; // 同一種等待只印一次

    const wait = async (reason) => {
        if (waitingFor !== reason) console.log(`⏳ [骨粉催熟] ${reason}`);
        waitingFor = reason;
        await sleep(BONEMEAL_CONFIG.waitMs);
    };

    while (isActive()) {
        if (Date.now() - lastReportAt >= BONEMEAL_CONFIG.reportEveryMs) {
            const { x, y, z } = bot.entity.position;
            console.log(`📊 [骨粉催熟] 已使用骨粉 ${used} 次，目前在 (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`);
            lastReportAt = Date.now();
        }

        // 踏板只在腳踩著的時候作用：離開那一格（不管是被推、被樹葉擠開或其他原因）就立刻踏回去
        if (standAt && !isCenteredOn(bot, ...standAt, BONEMEAL_CONFIG.centerTolerance)) {
            if (!offReported) {
                const { x, y, z } = bot.entity.position;
                console.log(`⚠️ [骨粉催熟] 離開定點，目前在 (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})，上一個動作：${lastAction}`);
                offReported = true;
            }
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) {
                // 太遠（例如被傳走）：等待；死亡的話任務模式會從第一步重來
                await wait('離定點太遠或被擋住，等待回到附近...');
            }
            continue;
        }
        offReported = false;

        const boneMeal = bot.inventory.items().find((item) => item.name === BONE_MEAL);
        if (!boneMeal) {
            await wait('身上沒有骨粉，等待補給...');
            continue;
        }

        const target = findBonemealTarget(bot, ids);
        if (!target) {
            await wait('附近夠得到的地方沒有樹苗，等待中...');
            continue;
        }

        waitingFor = '';
        try {
            // 站在定點上只轉頭、右鍵，不留任何移動按鍵
            bot.clearControlStates();
            if (!bot.heldItem || bot.heldItem.name !== BONE_MEAL) {
                await withTimeout(bot.equip(boneMeal, 'hand'), BONEMEAL_CONFIG.actionTimeoutMs, '換上骨粉逾時');
            }
            const { x, y, z } = target.position;
            lastAction = `對 (${x}, ${y}, ${z}) 的 ${target.name} 使用骨粉`;
            await withTimeout(bot.activateBlock(target), BONEMEAL_CONFIG.actionTimeoutMs, '右鍵逾時');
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

// 長到最大的甜莓叢不能再催熟，拿骨粉右鍵會變成採收莓果（採完退回小叢，又能繼續催熟）
const SWEET_BERRY_MAX_AGE = 3;

/** 已經長到最大、骨粉催不動的方塊（目前只有甜莓叢需要分辨）。 */
function isFullyGrown(block) {
    if (block.name !== 'sweet_berry_bush' || typeof block.getProperties !== 'function') return false;
    return Number(block.getProperties().age) >= SWEET_BERRY_MAX_AGE;
}

/** 站著不動夠得到的最近一棵樹苗；還能長的優先，長滿的甜莓叢排最後（右鍵採收，讓它重新長）。 */
function findBonemealTarget(bot, ids) {
    const feet = bot.entity.position;
    return bot.findBlocks({ matching: ids, maxDistance: Math.ceil(BONEMEAL_CONFIG.reach) + 2, count: 64 })
        .map((position) => bot.blockAt(position))
        .filter((block) => block && canReach(bot, block))
        .sort((a, b) => (isFullyGrown(a) - isFullyGrown(b)) || (a.position.distanceTo(feet) - b.position.distanceTo(feet)))[0] || null;
}

module.exports = { startBonemealLoop, stopBonemealLoop, resolveBonemealBlocks, findBonemealTarget };
