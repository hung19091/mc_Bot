// 骨粉催熟：站在定點（骨粉由裝置噴給 BOT，或事先用 take 從箱子拿），拿骨粉右鍵搆得到的樹苗或指定方塊（例如甜莓叢），直到任務系統叫停。
// 不會為了找樹苗而離開定點：離開踏板就拿不到骨粉，樹苗在斜對角也直接從定點右鍵。
// 身上骨粉用完時，先回 take 拿過骨粉的箱子補，沒有再找定點附近其他箱子／木桶，拿到就踏回定點繼續；
// 拿的數量照側邊欄任務還差多少（背包滿了就能拿多少拿多少，用掉騰出空位後再補）。補來的骨粉任務結束後一起歸還。
// 只要離開定點那一格（被推、被長出來的樹擠開…）就立刻踏回去；死亡後由任務模式從第一步（/warp）重新來過。
const { sleep, errorMessage, haltBot, withTimeout } = require('../core/utils');
const { stepOnto, isCenteredOn } = require('./movement');
const { takeFromChest } = require('./borrow');
const { readTask } = require('./shared');

const BONEMEAL_CONFIG = {
    reach: 4.5,             // 站著不動能點到的距離（從眼睛算）
    useEveryMs: 250,        // 每次右鍵的間隔，太快可能被伺服器當成作弊
    waitMs: 1000,           // 沒骨粉或沒樹苗時，隔多久再看
    reportEveryMs: 30000,
    actionTimeoutMs: 5000,  // 換骨粉、右鍵超過這麼久沒回應就放棄這一下，避免整個迴圈卡住不再檢查位置
    centerTolerance: 0.35,  // 腳的中心離踏板中央超過這麼多就站回去（再偏就可能被判定不在踏板上）
    refillSearchRadius: 8,  // 骨粉用完時，找定點附近這個距離內的箱子／木桶
    refillMaxChests: 12,    // 一次最多翻幾個箱子
    emptyChestRetryMs: 5 * 60 * 1000, // 翻過沒骨粉的箱子，隔這麼久才再翻
    refillFailWaitMs: 30000 // 所有箱子都沒骨粉時，隔這麼久再找一輪
};

const REFILL_CONTAINERS = ['chest', 'trapped_chest', 'barrel'];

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
 * 補骨粉要翻哪些箱子：先翻 take 拿過骨粉的箱子，再翻附近其他箱子；最近翻過沒骨粉的先跳過。
 * @param {number[][]} known take 拿過骨粉的箱子座標
 * @param {number[][]} nearby 附近找到的箱子座標（由近到遠）
 * @param {Map<string, number>} emptyUntil 座標 → 這個時間以前不再翻
 * @returns {number[][]}
 */
function pickRefillChests(known, nearby, emptyUntil, now = Date.now(), max = BONEMEAL_CONFIG.refillMaxChests) {
    const seen = new Set();
    const result = [];
    for (const pos of [...known, ...nearby]) {
        const key = pos.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        if ((emptyUntil.get(key) ?? 0) > now) continue;
        result.push(pos);
    }
    return result.slice(0, max);
}

/** 側邊欄任務還差多少，補成整組；讀不到回傳 undefined（箱子裡有多少拿多少）。 */
function refillCount(bot) {
    try {
        const info = readTask(bot);
        if (!info || info.progress == null || info.total == null) return undefined;
        const need = info.total - info.progress;
        return need > 0 ? Math.ceil(need / 64) * 64 : 64;
    } catch {
        return undefined;
    }
}

const countBoneMeal = (bot) => bot.inventory.items().filter((item) => item.name === BONE_MEAL).reduce((sum, item) => sum + item.count, 0);

/**
 * 骨粉用完時去箱子補。拿到回傳 true。
 * @param {{known: number[][], borrowed: object[]|null, emptyUntil: Map<string, number>, warp: string|null}} supply
 */
async function refillBoneMeal(bot, supply, isActive) {
    const ids = REFILL_CONTAINERS.map((name) => bot.registry.blocksByName[name]).filter(Boolean).map((block) => block.id);
    const nearby = (bot.findBlocks({ matching: ids, maxDistance: BONEMEAL_CONFIG.refillSearchRadius, count: 64 }) || [])
        .map((pos) => [pos.x, pos.y, pos.z]);
    const chests = pickRefillChests(supply.known, nearby, supply.emptyUntil);
    if (chests.length === 0) return false;
    console.log(`🔎 [骨粉催熟] 身上骨粉用完了，去 ${chests.length} 個箱子找骨粉`);
    const count = refillCount(bot);
    for (const chest of chests) {
        if (!isActive()) return false;
        const before = countBoneMeal(bot);
        try {
            const record = await takeFromChest(bot, { names: [BONE_MEAL], chest, count, optional: true, warp: supply.warp, fromStorage: false }, isActive);
            if (record && supply.borrowed && !supply.borrowed.some((r) => r.chest && r.chest.join(',') === chest.join(','))) {
                supply.borrowed.push(record); // 任務結束後歸還沒用完的
            }
        } catch (err) {
            console.log(`⚠️ [骨粉催熟] 翻箱子 (${chest.join(', ')}) 失敗：${errorMessage(err)}`);
        }
        const got = countBoneMeal(bot) - before;
        if (got > 0) {
            console.log(`✅ [骨粉催熟] 從箱子 (${chest.join(', ')}) 補到骨粉 ${got} 個`);
            if (!supply.known.some((pos) => pos.join(',') === chest.join(','))) supply.known.unshift(chest);
            return true;
        }
        supply.emptyUntil.set(chest.join(','), Date.now() + BONEMEAL_CONFIG.emptyChestRetryMs);
    }
    return false;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{blocks?: true|string[], standAt?: number[]|null, supplyChests?: number[][], borrowed?: object[]|null, warp?: string|null}} options
 *   blocks：要催熟的方塊，預設所有樹苗；standAt：定點（上一個 goto），被擠開時走回去；
 *   supplyChests：take 拿過骨粉的箱子（骨粉用完先回這裡補）；borrowed：補來的骨粉記在這裡，任務結束後歸還；warp：歸還時用的傳送指令
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startBonemealLoop(bot, { blocks = true, standAt = null, supplyChests = [], borrowed = null, warp = null } = {}) {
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

    const supply = { known: supplyChests.map((pos) => [...pos]), borrowed, emptyUntil: new Map(), warp };
    bonemealLoop(bot, { ids: types.map((type) => type.id), standAt, supply }, isActive)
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

async function bonemealLoop(bot, { ids, standAt, supply }, isActive) {
    let used = 0;
    let lastAction = '開始'; // 被擠開時印出來，方便判斷是誰造成的
    let offReported = false; // 每次離開定點只印一次
    let lastReportAt = Date.now();
    let waitingFor = ''; // 同一種等待只印一次
    let nextRefillAt = 0;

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
            if (supply && Date.now() >= nextRefillAt) {
                haltBot(bot);
                if (await refillBoneMeal(bot, supply, isActive)) {
                    waitingFor = '';
                    continue; // 回到迴圈開頭會先踏回定點
                }
                nextRefillAt = Date.now() + BONEMEAL_CONFIG.refillFailWaitMs;
            }
            await wait('身上沒有骨粉，附近箱子也找不到，等待補給...');
            continue;
        }

        const target = findBonemealTarget(bot, ids);
        if (!target) {
            await wait('附近搆得到的地方沒有樹苗，等待中...');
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

/** 站著不動搆得到的最近一棵樹苗；還能長的優先，長滿的甜莓叢排最後（右鍵採收，讓它重新長）。 */
function findBonemealTarget(bot, ids) {
    const feet = bot.entity.position;
    return bot.findBlocks({ matching: ids, maxDistance: Math.ceil(BONEMEAL_CONFIG.reach) + 2, count: 64 })
        .map((position) => bot.blockAt(position))
        .filter((block) => block && canReach(bot, block))
        .sort((a, b) => (isFullyGrown(a) - isFullyGrown(b)) || (a.position.distanceTo(feet) - b.position.distanceTo(feet)))[0] || null;
}

module.exports = { startBonemealLoop, stopBonemealLoop, resolveBonemealBlocks, findBonemealTarget, pickRefillChests };
