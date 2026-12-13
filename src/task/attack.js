// 定點擊殺：站在怪物塔的擊殺點，攻擊打得到的指定怪物，直到任務系統叫停。
// 不追怪：怪物塔會把怪送到面前，離開擊殺點反而危險。被推開就踏回去，和骨粉定點一樣。
// 只打明確指定的怪物：殭屍化豬布林、終界使者這類被打會整群反擊，不能「看到敵對就打」。
const { sleep, errorMessage, haltBot } = require('../core/utils');
const { stepOnto, isOnBlock } = require('./movement');

const ATTACK_CONFIG = {
    reach: 3,               // 預設攻擊距離（從眼睛到怪物身體中心），原版玩家約 3 格，太遠可能被當成作弊
    cooldownMs: 650,        // 兩次攻擊的間隔：劍的攻擊冷卻約 0.6 秒，太快傷害會大打折扣
    waitMs: 500,            // 範圍內沒有目標時，隔多久再找
    reportEveryMs: 30000
};

// 拿得到就用的武器，前面的優先
const WEAPONS = [
    'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
    'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe'
];

let generation = 0;
let running = false;

/**
 * 要攻擊的怪物名稱是否都存在。
 * @returns {string[]|null} 正確時回傳名稱陣列
 */
function resolveAttackTargets(registry, names) {
    if (!Array.isArray(names) || names.length === 0) return null;
    return names.every((name) => registry.entitiesByName[name]) ? names : null;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{mobs: string[], radius?: number, standAt?: number[]|null}} options
 *   mobs：要打的怪物名稱（例如 pillager）；radius：攻擊距離；standAt：擊殺點（上一個 goto）
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startAttackLoop(bot, { mobs, radius = ATTACK_CONFIG.reach, standAt = null }) {
    stopAttackLoop();
    const names = resolveAttackTargets(bot.registry, mobs);
    if (!names) {
        console.log(`❌ [定點擊殺] 怪物名稱有誤：${JSON.stringify(mobs)}`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`⚔️ [定點擊殺] 開始攻擊 ${radius} 格內的 ${names.join('、')}`);

    attackLoop(bot, { names: new Set(names), radius, standAt }, isActive)
        .catch((err) => console.error('❌ [定點擊殺] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopAttackLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [定點擊殺] 已停止。');
}

async function attackLoop(bot, { names, radius, standAt }, isActive) {
    let hits = 0;
    let lastReportAt = Date.now();
    let offReported = false;

    while (isActive()) {
        if (Date.now() - lastReportAt >= ATTACK_CONFIG.reportEveryMs) {
            console.log(`📊 [定點擊殺] 已攻擊 ${hits} 次`);
            lastReportAt = Date.now();
        }

        if (standAt && !isOnBlock(bot, ...standAt)) {
            if (!offReported) {
                const { x, y, z } = bot.entity.position;
                console.log(`⚠️ [定點擊殺] 離開擊殺點，目前在 (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})，踏回去`);
                offReported = true;
            }
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) await sleep(ATTACK_CONFIG.waitMs);
            continue;
        }
        offReported = false;

        const target = findAttackTarget(bot, names, radius);
        if (!target) {
            await sleep(ATTACK_CONFIG.waitMs);
            continue;
        }

        try {
            await equipWeapon(bot);
            await bot.lookAt(target.position.offset(0, target.height * 0.6, 0), true);
            bot.attack(target);
            hits += 1;
        } catch (err) {
            if (!isActive()) return;
            console.log(`⚠️ [定點擊殺] 攻擊 ${target.name} 失敗：${errorMessage(err)}`);
        }
        await sleep(ATTACK_CONFIG.cooldownMs);
    }
}

/** 打得到的指定怪物裡最近的一隻（距離從眼睛算到怪物身體中心）。 */
function findAttackTarget(bot, names, radius) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    let best = null;
    let bestDistance = Infinity;
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity === bot.entity || !names.has(entity.name)) continue;
        const distance = eye.distanceTo(entity.position.offset(0, (entity.height ?? 1.8) / 2, 0));
        if (distance <= radius && distance < bestDistance) {
            best = entity;
            bestDistance = distance;
        }
    }
    return best;
}

/** 手上不是武器時，換上背包裡最好的劍或斧頭；沒有就空手打。 */
async function equipWeapon(bot) {
    if (bot.heldItem && WEAPONS.includes(bot.heldItem.name)) return;
    const items = bot.inventory.items();
    for (const name of WEAPONS) {
        const weapon = items.find((item) => item.name === name);
        if (weapon) {
            await bot.equip(weapon, 'hand');
            return;
        }
    }
}

module.exports = { startAttackLoop, stopAttackLoop, resolveAttackTargets, findAttackTarget };
