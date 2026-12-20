// 定點繁殖：站在動物圍欄旁，拿對應的食物餵夠得到的成年動物，一次餵同種的兩隻讓牠們生小孩，
// 直到任務系統叫停。不走進圍欄：動物會擠來擠去，站在定點等牠們晃過來就好。
// 動物排成長長的圍欄時用 path：沿著路線直走來回巡，每走幾格停下來把左右夠得到的都餵一輪。
//
// 伺服器不會告訴我們哪隻動物還在繁殖冷卻，所以自己記：餵過的動物 5 分鐘內不再餵。
// 幼年動物不餵（餵了只會長大快一點，浪費食物）。
const { sleep, errorMessage, haltBot, notifyMaster } = require('../core/utils');
const { stepOnto, isOnBlock, goToBlock, walkStraightTo } = require('./movement');
const { equipToHand } = require('./equipItem');
const { syncInventory } = require('./inventoryCraft');

const BREEDING_CONFIG = {
    reach: 4,                   // 站著不動能餵到的距離（從眼睛到動物身體中心）
    breedCooldownMs: 5 * 60 * 1000 + 5000, // 原版生完小孩 5 分鐘內不能再繁殖
    feedPauseMs: 300,           // 餵完一隻等一下再餵下一隻
    waitMs: 2000,               // 沒得餵時，隔多久再看
    reportEveryMs: 60000,
    patrolStepBlocks: 3,        // path 巡邏：每走這麼多格停下來餵一輪
    patrolMaxFeedsPerStop: 20,  // 一站最多餵幾對，避免卡在同一站
    heartsWaitMs: 1500,         // 餵完等這麼久看動物有沒有冒愛心（伺服器送「進入求偶」事件）
    failReportEveryMs: 30000    // 餵了沒反應的詳細原因，每 30 秒最多印一次
};

const LOVE_STATUS = 18; // entity_status 18：動物冒愛心（吃了食物、進入求偶狀態）

// 動物 → 繁殖食物（前面的優先用）。只收「不用先馴服」的動物。
const BREEDING_FOODS = {
    cow: ['wheat'],
    mooshroom: ['wheat'],
    sheep: ['wheat'],
    goat: ['wheat'],
    pig: ['carrot', 'potato', 'beetroot'],
    chicken: ['wheat_seeds', 'melon_seeds', 'pumpkin_seeds', 'beetroot_seeds', 'torchflower_seeds'],
    rabbit: ['carrot', 'golden_carrot', 'dandelion'],
    turtle: ['seagrass'],
    panda: ['bamboo'],
    fox: ['sweet_berries', 'glow_berries'],
    frog: ['slime_ball'],
    strider: ['warped_fungus'],
    hoglin: ['crimson_fungus'],
    camel: ['cactus'],
    sniffer: ['torchflower_seeds']
};

let generation = 0;
let running = false;

/**
 * 要繁殖的動物。true = 所有認得的動物；陣列 = 指定動物（要在 BREEDING_FOODS 裡）。有誤回傳 null。
 * @param {true|string[]} animals
 * @returns {string[]|null}
 */
function resolveBreedingAnimals(animals) {
    if (animals === true) return Object.keys(BREEDING_FOODS);
    if (!Array.isArray(animals) || animals.length === 0) return null;
    return animals.every((name) => BREEDING_FOODS[name]) ? animals : null;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{animals?: true|string[], radius?: number, standAt?: number[]|null, path?: number[][]|null}} options
 *   path：巡邏路線（至少兩個 [x, y, z]），沿線直走來回、每幾格停下來餵；有 path 時不管 standAt
 * @returns {boolean}
 */
function startBreedingLoop(bot, { animals = true, radius = BREEDING_CONFIG.reach, standAt = null, path = null } = {}) {
    stopBreedingLoop();
    const names = resolveBreedingAnimals(animals);
    if (!names) {
        console.log(`❌ [繁殖] 動物名稱有誤：${JSON.stringify(animals)}（可用：${Object.keys(BREEDING_FOODS).join('、')}）`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    const stops = path ? patrolStops(path) : null;
    console.log(`🐄 [繁殖] 開始餵 ${radius} 格內的成年動物（${animals === true ? '任何認得的動物' : names.join('、')}）`
        + (stops ? `，沿路線來回巡邏（${stops.length} 站）` : ''));

    breedingLoop(bot, { names, radius, standAt, stops }, isActive)
        .catch((err) => console.error('❌ [繁殖] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopBreedingLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [繁殖] 已停止。');
}

/**
 * 把巡邏路線切成一站一站：每段每 patrolStepBlocks 格一站（含頭尾），座標取整數。
 * @param {number[][]} path
 * @returns {number[][]}
 */
function patrolStops(path) {
    const stops = [path[0].map(Math.round)];
    for (let i = 1; i < path.length; i++) {
        const [ax, ay, az] = path[i - 1];
        const [bx, by, bz] = path[i];
        const length = Math.hypot(bx - ax, bz - az);
        const count = Math.max(1, Math.round(length / BREEDING_CONFIG.patrolStepBlocks));
        for (let k = 1; k <= count; k++) {
            const t = k / count;
            stops.push([Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t), Math.round(az + (bz - az) * t)]);
        }
    }
    return stops;
}

async function breedingLoop(bot, { names, radius, standAt, stops }, isActive) {
    const state = {
        fedAt: new Map(), // 實體 id → 上次餵的時間
        pairs: 0,
        lastReportAt: Date.now(),
        waitingFor: '',
        noFoodNotified: false,
        hearts: 0,          // 冒出愛心的次數（伺服器確認餵成功）
        failures: 0,        // 餵了沒反應的次數
        lastFailReportAt: 0
    };
    const wait = async (reason) => {
        if (state.waitingFor !== reason) console.log(`⏳ [繁殖] ${reason}`);
        state.waitingFor = reason;
        await sleep(BREEDING_CONFIG.waitMs);
    };
    const context = { names, radius, state, wait };

    if (stops) {
        await patrolLoop(bot, stops, context, isActive);
        return;
    }

    while (isActive()) {
        if (standAt && !isOnBlock(bot, ...standAt)) {
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) await wait('離圍欄太遠或被擋住，等待回到附近...');
            continue;
        }
        const result = await feedOnePair(bot, context, isActive);
        if (result === 'no-pair') await wait('夠得到的地方沒有兩隻可以繁殖的同種成年動物，等牠們冷卻或晃過來...');
    }
}

/**
 * 沿路線來回：走到一站 → 把夠得到的都餵完 → 直走到下一站；走到底就掉頭。
 * 直走被擋住時改用尋路，還是過不去就掉頭。
 */
async function patrolLoop(bot, stops, context, isActive) {
    try {
        await goToBlock(bot, stops[0], isActive); // 從傳送點走到路線起點
    } catch (err) {
        console.log(`❌ [繁殖] 走不到巡邏路線起點：${errorMessage(err)}`);
        notifyMaster(bot, `🐄 繁殖巡邏走不到路線起點 (${stops[0].join(', ')})，請檢查 path 或在前面加 goto。`);
        return;
    }
    let index = 0;
    let direction = 1;
    while (isActive()) {
        // 在這一站把夠得到的都餵完（或身上沒食物時等補給）
        for (let i = 0; i < BREEDING_CONFIG.patrolMaxFeedsPerStop && isActive(); i++) {
            const result = await feedOnePair(bot, context, isActive);
            if (result === 'no-pair') break;
        }
        if (!isActive()) return;

        if (stops.length === 1) {
            await context.wait('巡邏路線只有一站，原地等動物冷卻...');
            continue;
        }
        let next = index + direction;
        if (next < 0 || next >= stops.length) {
            direction = -direction;
            next = index + direction;
        }
        const [x, y, z] = stops[next];
        let arrived = await walkStraightTo(bot, x, y, z, isActive, { quiet: true });
        if (!arrived && isActive()) {
            try {
                await goToBlock(bot, stops[next], isActive);
                arrived = true;
            } catch (err) {
                console.log(`⚠️ [繁殖] 走不到 (${x}, ${y}, ${z})，掉頭：${errorMessage(err)}`);
            }
        }
        if (!isActive()) return;
        if (arrived) index = next;
        else direction = -direction;
    }
}

/**
 * 找一對夠得到的動物餵下去。
 * @returns {Promise<'fed'|'no-pair'|'no-food'>}
 */
async function feedOnePair(bot, { names, radius, state, wait }, isActive) {
    if (Date.now() - state.lastReportAt >= BREEDING_CONFIG.reportEveryMs) {
        console.log(`📊 [繁殖] 已餵成 ${state.pairs} 對（冒愛心 ${state.hearts} 隻，餵了沒反應 ${state.failures} 次）`);
        state.lastReportAt = Date.now();
    }
    const now = Date.now();
    for (const [id, time] of state.fedAt) {
        if (now - time > BREEDING_CONFIG.breedCooldownMs || !bot.entities[id]) state.fedAt.delete(id);
    }

    const plan = findBreedingPair(bot, { names, radius, fedAt: state.fedAt });
    if (plan.reason === 'no-food') {
        if (!state.noFoodNotified) {
            notifyMaster(bot, `🐄 身上沒有附近動物吃的食物（${plan.detail}），繁殖任務暫停，請補給 BOT。`);
            state.noFoodNotified = true;
        }
        await wait(`身上沒有食物（${plan.detail}），等待補給...`);
        return 'no-food';
    }
    state.noFoodNotified = false;
    if (!plan.pair) return 'no-pair';

    state.waitingFor = '';
    bot.clearControlStates();
    let fed = 0;
    for (const animal of plan.pair) {
        if (!isActive()) return 'fed';
        try {
            await feed(bot, animal, plan.food);
            state.fedAt.set(animal.id, Date.now());
            fed += 1;
            state.hearts += 1;
        } catch (err) {
            if (!isActive()) return 'fed';
            state.failures += 1;
            // 正在冷卻的動物餵了也不會有反應，會一直出現；詳細原因限流印
            if (Date.now() - state.lastFailReportAt >= BREEDING_CONFIG.failReportEveryMs) {
                state.lastFailReportAt = Date.now();
                console.log(`⚠️ [繁殖] 餵 ${animal.name} 失敗：${errorMessage(err)}`);
            }
            state.fedAt.set(animal.id, Date.now()); // 先跳過這隻，避免一直卡在同一隻
        }
        await sleep(BREEDING_CONFIG.feedPauseMs);
    }
    if (fed === 2) state.pairs += 1;
    return 'fed';
}

const countItem = (bot, name) => bot.inventory.items().filter((item) => item.name === name).reduce((sum, item) => sum + item.count, 0);

/** 等這隻動物冒愛心（伺服器送 entity_status 18），等到回傳 true。 */
function waitForHearts(bot, entityId, timeoutMs) {
    const client = bot._client;
    if (!client || typeof client.on !== 'function') return Promise.resolve(true); // 測試用的假 bot：不檢查
    return new Promise((resolve) => {
        const onStatus = (packet) => {
            if (packet.entityId !== entityId || packet.entityStatus !== LOVE_STATUS) return;
            finish(true);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        function finish(result) {
            clearTimeout(timer);
            client.removeListener('entity_status', onStatus);
            resolve(result);
        }
        client.on('entity_status', onStatus);
    });
}

/**
 * 拿食物右鍵動物。以前用 bot.equip 換食物，伺服器沒回應時會「切了快捷欄卻沒把食物搬過來」，
 * 手上不是食物就餵不到也不報錯（實測繁殖任務一直 0 進度）；改用自己點的 equipToHand 並確認手上真的是食物。
 * 右鍵照一般玩家的送法：先送「點在身上哪裡」再送「互動」。餵完要看到愛心才算成功。
 */
async function feed(bot, animal, foodName) {
    const food = bot.inventory.items().find((item) => item.name === foodName);
    if (!food) throw new Error(`身上的 ${foodName} 用完了`);
    if (!(await equipToHand(bot, food))) {
        throw new Error(`沒辦法把 ${foodName} 拿到手上（手上是 ${bot.heldItem ? bot.heldItem.name : '空手'}）`);
    }
    const aim = animal.position.offset(0, (animal.height ?? 1) * 0.5, 0);
    await bot.lookAt(aim, true);
    const before = countItem(bot, foodName);
    // 伺服器擋下時常在動作列或系統訊息說原因（例如領地沒有權限），小黑窗平常不印這些，這裡另外收
    const messages = [];
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (text && messages.length < 3 && !messages.includes(text)) messages.push(position === 'game_info' ? `（動作列）${text}` : text);
    };
    if (typeof bot.on === 'function') bot.on('messagestr', onMessage);
    let loved;
    try {
        const hearts = waitForHearts(bot, animal.id, BREEDING_CONFIG.heartsWaitMs);
        if (typeof bot.activateEntityAt === 'function') await bot.activateEntityAt(animal, aim);
        await bot.activateEntity(animal);
        loved = await hearts;
    } finally {
        if (typeof bot.removeListener === 'function') bot.removeListener('messagestr', onMessage);
    }
    if (loved) return;
    await syncInventory(bot);
    const distance = bot.entity.position.distanceTo(animal.position).toFixed(1);
    const said = messages.length > 0 ? `；伺服器說：${messages.join(' ｜ ')}` : '；伺服器沒說什麼';
    throw new Error(`餵了沒冒愛心（${foodName} ${before} → ${countItem(bot, foodName)}、手上 ${bot.heldItem ? bot.heldItem.name : '空手'}、`
        + `距離 ${distance} 格${said}；冷卻中的動物也會這樣）`);
}

/** 動物是否幼年：看實體資料的 baby 欄位。 */
function isBaby(bot, entity) {
    const keys = bot.registry.entitiesByName[entity.name]?.metadataKeys;
    const index = keys ? keys.indexOf('baby') : -1;
    return index >= 0 && entity.metadata?.[index] === true;
}

/**
 * 找一對可以餵的同種成年動物，以及身上有的對應食物。
 * @returns {{pair?: object[], food?: string, reason?: 'no-food', detail?: string}}
 *   找到時 pair 是兩隻動物；附近有動物但身上沒有牠們吃的食物時 reason 為 'no-food'
 */
function findBreedingPair(bot, { names, radius, fedAt }) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const inventory = new Set(bot.inventory.items().map((item) => item.name));
    const bySpecies = new Map();
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity === bot.entity || !names.includes(entity.name)) continue;
        if (fedAt.has(entity.id) || isBaby(bot, entity)) continue;
        const distance = eye.distanceTo(entity.position.offset(0, (entity.height ?? 1) / 2, 0));
        if (distance > radius) continue;
        if (!bySpecies.has(entity.name)) bySpecies.set(entity.name, []);
        bySpecies.get(entity.name).push({ entity, distance });
    }

    const missing = [];
    // 數量最多的動物優先，比較容易一直湊得到一對
    const species = [...bySpecies.entries()]
        .filter(([, list]) => list.length >= 2)
        .sort((a, b) => b[1].length - a[1].length);
    for (const [name, list] of species) {
        const food = BREEDING_FOODS[name].find((item) => inventory.has(item));
        if (!food) {
            missing.push(`${name} 要 ${BREEDING_FOODS[name].join('／')}`);
            continue;
        }
        const pair = list.sort((a, b) => a.distance - b.distance).slice(0, 2).map((entry) => entry.entity);
        return { pair, food };
    }
    if (missing.length > 0) return { reason: 'no-food', detail: missing.join('；') };
    return {};
}

module.exports = { startBreedingLoop, stopBreedingLoop, resolveBreedingAnimals, findBreedingPair, isBaby, patrolStops, feed, BREEDING_FOODS, BREEDING_CONFIG };
