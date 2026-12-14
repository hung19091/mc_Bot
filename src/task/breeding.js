// 定點繁殖：站在動物圍欄旁，拿對應的食物餵夠得到的成年動物，一次餵同種的兩隻讓牠們生小孩，
// 直到任務系統叫停。不走進圍欄：動物會擠來擠去，站在定點等牠們晃過來就好。
//
// 伺服器不會告訴我們哪隻動物還在繁殖冷卻，所以自己記：餵過的動物 5 分鐘內不再餵。
// 幼年動物不餵（餵了只會長大快一點，浪費食物）。
const { sleep, errorMessage, haltBot, notifyMaster } = require('../core/utils');
const { stepOnto, isOnBlock } = require('./movement');

const BREEDING_CONFIG = {
    reach: 4,                   // 站著不動能餵到的距離（從眼睛到動物身體中心）
    breedCooldownMs: 5 * 60 * 1000 + 5000, // 原版生完小孩 5 分鐘內不能再繁殖
    feedPauseMs: 300,           // 餵完一隻等一下再餵下一隻
    waitMs: 2000,               // 沒得餵時，隔多久再看
    reportEveryMs: 60000
};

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
 * @param {{animals?: true|string[], radius?: number, standAt?: number[]|null}} options
 * @returns {boolean}
 */
function startBreedingLoop(bot, { animals = true, radius = BREEDING_CONFIG.reach, standAt = null } = {}) {
    stopBreedingLoop();
    const names = resolveBreedingAnimals(animals);
    if (!names) {
        console.log(`❌ [繁殖] 動物名稱有誤：${JSON.stringify(animals)}（可用：${Object.keys(BREEDING_FOODS).join('、')}）`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`🐄 [繁殖] 開始餵 ${radius} 格內的成年動物（${animals === true ? '任何認得的動物' : names.join('、')}）`);

    breedingLoop(bot, { names, radius, standAt }, isActive)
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

async function breedingLoop(bot, { names, radius, standAt }, isActive) {
    const fedAt = new Map(); // 實體 id → 上次餵的時間
    let pairs = 0;
    let lastReportAt = Date.now();
    let waitingFor = '';
    let noFoodNotified = false;

    const wait = async (reason) => {
        if (waitingFor !== reason) console.log(`⏳ [繁殖] ${reason}`);
        waitingFor = reason;
        await sleep(BREEDING_CONFIG.waitMs);
    };

    while (isActive()) {
        if (Date.now() - lastReportAt >= BREEDING_CONFIG.reportEveryMs) {
            console.log(`📊 [繁殖] 已餵 ${pairs} 對`);
            lastReportAt = Date.now();
        }

        if (standAt && !isOnBlock(bot, ...standAt)) {
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) await wait('離圍欄太遠或被擋住，等待回到附近...');
            continue;
        }

        const now = Date.now();
        for (const [id, time] of fedAt) {
            if (now - time > BREEDING_CONFIG.breedCooldownMs || !bot.entities[id]) fedAt.delete(id);
        }

        const plan = findBreedingPair(bot, { names, radius, fedAt });
        if (plan.reason === 'no-food') {
            if (!noFoodNotified) {
                notifyMaster(bot, `🐄 身上沒有附近動物吃的食物（${plan.detail}），繁殖任務暫停，請補給 BOT。`);
                noFoodNotified = true;
            }
            await wait(`身上沒有食物（${plan.detail}），等待補給...`);
            continue;
        }
        noFoodNotified = false;
        if (!plan.pair) {
            await wait('夠得到的地方沒有兩隻可以繁殖的同種成年動物，等牠們冷卻或晃過來...');
            continue;
        }

        waitingFor = '';
        bot.clearControlStates();
        let fed = 0;
        for (const animal of plan.pair) {
            if (!isActive()) return;
            try {
                await feed(bot, animal, plan.food);
                fedAt.set(animal.id, Date.now());
                fed += 1;
            } catch (err) {
                if (!isActive()) return;
                console.log(`⚠️ [繁殖] 餵 ${animal.name} 失敗：${errorMessage(err)}`);
                fedAt.set(animal.id, Date.now()); // 先跳過這隻，避免一直卡在同一隻
            }
            await sleep(BREEDING_CONFIG.feedPauseMs);
        }
        if (fed === 2) pairs += 1;
    }
}

async function feed(bot, animal, foodName) {
    const food = bot.inventory.items().find((item) => item.name === foodName);
    if (!food) throw new Error(`身上的 ${foodName} 用完了`);
    if (!bot.heldItem || bot.heldItem.name !== foodName) await bot.equip(food, 'hand');
    await bot.lookAt(animal.position.offset(0, (animal.height ?? 1) * 0.5, 0), true);
    await bot.activateEntity(animal);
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

module.exports = { startBreedingLoop, stopBreedingLoop, resolveBreedingAnimals, findBreedingPair, isBaby, BREEDING_FOODS };
