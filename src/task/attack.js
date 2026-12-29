// 定點擊殺：站在怪物塔的擊殺點，攻擊打得到的指定怪物，直到任務系統叫停。
// 不追怪：怪物塔會把怪送到面前，離開擊殺點反而危險。被推開就踏回去，和骨粉定點一樣。
// 優先打明確指定的怪物。超過 5 秒沒看到目標，就先清掉打得到的雜怪（其他敵對生物），
// 讓目標怪有空間、有名額生成（實測：雜魚擠成一坨，沉屍一直沒生成）；目標一出現馬上改打目標。
// 殭屍化豬布林、終界使者這類被打會整群反擊、或打不贏的（伏守者、凋零…）不算雜怪，永遠不主動打。
const { sleep, errorMessage, haltBot } = require('../core/utils');
const { stepOnto, isOnBlock } = require('./movement');
const { eyeDistance, strike, targetsInReach, currentReach, currentMaxTargets } = require('../core/killAura');
const { isEatingNow } = require('../core/autoEat');

const ATTACK_CONFIG = {
    // 攻擊距離、一次打幾隻照 config.KILL_AURA（預設 3.5 格、3 隻；伺服器不接受會自動退回 2.9 格、1 隻，見 core/killAura.js）。
    // 任務規則寫了 radius 就照規則。這個值只是安全距離的參考
    reach: 2.9,
    cooldownMs: 650,        // 兩次攻擊的間隔：劍的攻擊冷卻約 0.6 秒，太快傷害會大打折扣
    waitMs: 500,            // 範圍內沒有目標時，隔多久再找
    clearAfterMs: 5000,     // 超過這麼久沒看到目標，就先清打得到的雜怪
    reportEveryMs: 30000,
    // 打了沒反應：同一隻連打這麼多下都沒受傷（伺服器沒算，例如被前面擠成一坨的雜怪擋住、隔著方塊），
    // 先略過牠 ignoreMs，馬上清擋在前面的雜怪（12/29 屍殼：打了 1840 下進度沒動，旁邊擠了十幾隻掠奪者、女巫）
    noEffectHits: 8,
    ignoreMs: 30000
};

// 拿得到就用的武器，前面的優先
const WEAPONS = [
    'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
    'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe'
];

// 雜怪：這些分類的生物，加上下面幾種；NEVER_CLEAR 裡的永遠不主動打
const JUNK_TYPES = new Set(['hostile']);
const EXTRA_JUNK = new Set(['ghast', 'magma_cube', 'phantom', 'slime']);
const NEVER_CLEAR = new Set([
    'zombified_piglin', 'piglin', 'piglin_brute', 'enderman', // 被打會整群反擊
    'warden', 'wither', 'elder_guardian', 'ender_dragon', 'giant', // 打不贏或不該碰
    'iron_golem', 'snow_golem', 'allay', 'shulker'
]);

/** 是不是可以順手清掉的雜怪（不含要打的目標）。 */
function isJunkMob(entity, targetNames) {
    if (!entity || !entity.name || targetNames.has(entity.name) || NEVER_CLEAR.has(entity.name)) return false;
    return JUNK_TYPES.has(entity.type) || EXTRA_JUNK.has(entity.name);
}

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
function startAttackLoop(bot, { mobs, radius = null, standAt = null }) {
    stopAttackLoop();
    const names = resolveAttackTargets(bot.registry, mobs);
    if (!names) {
        console.log(`❌ [定點擊殺] 怪物名稱有誤：${JSON.stringify(mobs)}`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`⚔️ [定點擊殺] 開始攻擊 ${radius ?? currentReach()} 格內的 ${names.join('、')}，一次最多 ${currentMaxTargets()} 隻`);

    attackLoop(bot, { names: new Set(names), radius, standAt }, isActive)
        .catch((err) => console.error('❌ [定點擊殺] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

/** 定點擊殺在跑（常駐殺戮光環這時讓給它）。 */
function isAttackRunning() {
    return running;
}

function stopAttackLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [定點擊殺] 已停止。');
}

async function attackLoop(bot, { names, radius, standAt }, isActive) {
    const noEffect = new Map(); // 實體 id → 打了幾下都沒受傷
    const ignored = new Map();  // 實體 id → 略過到什麼時候
    const onHurt = (entity) => { if (entity) noEffect.delete(entity.id); };
    if (typeof bot.on === 'function') bot.on('entityHurt', onHurt);
    try {
        await attackLoopBody(bot, { names, radius, standAt }, isActive, { noEffect, ignored });
    } finally {
        if (typeof bot.removeListener === 'function') bot.removeListener('entityHurt', onHurt);
    }
}

async function attackLoopBody(bot, { names, radius, standAt }, isActive, { noEffect, ignored }) {
    const usable = (entity) => !((ignored.get(entity.id) || 0) > Date.now()) && !blockedByBlock(bot, entity);
    let hits = 0;
    let junkHits = 0;
    let lastReportAt = Date.now();
    let offReported = false;
    let lastTargetAt = Date.now(); // 最後一次看到目標的時間
    let clearing = false;

    while (isActive()) {
        // 每輪重新讀：伺服器不接受長距離會中途退回安全距離
        const reach = radius ?? currentReach();
        if (Date.now() - lastReportAt >= ATTACK_CONFIG.reportEveryMs) {
            console.log(`📊 [定點擊殺] 已攻擊目標 ${hits} 次、雜怪 ${junkHits} 次｜附近：${describeNearby(bot, names, reach)}`);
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

        let target = findAttackTarget(bot, names, reach, (entity) => names.has(entity.name) && usable(entity));
        // 目標在範圍內但都打不動（略過中、隔著方塊）：不用等，馬上清擋在前面的雜怪
        const stuckTargets = !target && Boolean(findAttackTarget(bot, names, reach));
        let isJunk = false;
        if (target) {
            lastTargetAt = Date.now();
            if (clearing) console.log(`🎯 [定點擊殺] ${target.name} 出現了，改打目標`);
            clearing = false;
        } else if (stuckTargets || Date.now() - lastTargetAt >= ATTACK_CONFIG.clearAfterMs) {
            target = findAttackTarget(bot, names, reach, (entity) => isJunkMob(entity, names));
            isJunk = Boolean(target);
            if (target && !clearing) {
                console.log(`🧹 [定點擊殺] ${ATTACK_CONFIG.clearAfterMs / 1000} 秒沒看到目標，先清雜怪：${describeNearby(bot, names, reach)}`);
                clearing = true;
            }
        }
        if (!target) {
            await sleep(ATTACK_CONFIG.waitMs);
            continue;
        }

        // 自動吃飯吃到一半：先別換劍、別攻擊（會打斷吃東西，飽食度一直沒漲）
        if (isEatingNow()) {
            await sleep(200);
            continue;
        }
        try {
            await equipWeapon(bot);
            // 同一類（目標或雜怪）打得到的一起打，最近的那隻先、轉頭看它
            const match = isJunk ? (entity) => isJunkMob(entity, names) && usable(entity) : (entity) => names.has(entity.name) && usable(entity);
            const others = targetsInReach(bot, match, reach, currentMaxTargets()).filter((entity) => entity !== target);
            const struck = [target, ...others].slice(0, currentMaxTargets());
            const sent = await strike(bot, struck, { look: true });
            if (isJunk) junkHits += sent;
            else hits += sent;
            if (sent > 0) {
                for (const entity of struck) {
                    const count = (noEffect.get(entity.id) || 0) + 1;
                    noEffect.set(entity.id, count);
                    if (count < ATTACK_CONFIG.noEffectHits) continue;
                    noEffect.delete(entity.id);
                    ignored.set(entity.id, Date.now() + ATTACK_CONFIG.ignoreMs);
                    console.log(`🚫 [定點擊殺] ${entity.name} 打了 ${count} 下都沒受傷（可能被前面的怪擋住、隔著方塊），先略過牠 ${ATTACK_CONFIG.ignoreMs / 1000} 秒、清前面的雜怪｜附近：${describeNearby(bot, names, reach)}`);
                }
            }
        } catch (err) {
            if (!isActive()) return;
            console.log(`⚠️ [定點擊殺] 攻擊 ${target.name} 失敗：${errorMessage(err)}`);
        }
        await sleep(ATTACK_CONFIG.cooldownMs);
    }
}

/** 附近 8 格內的生物統計（打得到的標 *），例如「husk×2*、zombie×5*、skeleton×1」。 */
function describeNearby(bot, names, radius) {
    const counts = new Map();
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity === bot.entity || !entity.name || entity.type === 'player' || entity.type === 'object' || entity.type === 'projectile' || entity.type === 'other') continue;
        const distance = eyeDistance(bot, entity);
        if (distance > 8) continue;
        const entry = counts.get(entity.name) || { count: 0, reachable: 0 };
        entry.count += 1;
        if (distance <= radius) entry.reachable += 1;
        counts.set(entity.name, entry);
    }
    if (counts.size === 0) return '沒有生物';
    return [...counts].map(([name, { count, reachable }]) => `${names.has(name) ? '🎯' : ''}${name}×${count}${reachable ? `（打得到 ${reachable}）` : ''}`).join('、');
}

/**
 * 打得到的怪物裡最近的一隻（距離從眼睛算到怪物碰撞箱最近的一點）。
 * 預設找指定的目標；給 match 就改用它挑（例如雜怪）。
 */
function findAttackTarget(bot, names, radius, match = (entity) => names.has(entity.name)) {
    let best = null;
    let bestDistance = Infinity;
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity === bot.entity || !match(entity)) continue;
        const distance = eyeDistance(bot, entity);
        if (distance <= radius && distance < bestDistance) {
            best = entity;
            bestDistance = distance;
        }
    }
    return best;
}

/**
 * BOT 跟怪物之間完全隔著方塊（玻璃、牆…）：從眼睛看怪物碰撞箱上的很多點（腳、腰、頭，四個邊和中間），
 * 全部被方塊擋住才算。刷怪塔常是人在塔底、怪在斜上方，只從縫隙看得到一部分（例如腳）也算打得到。
 * 伺服器的防作弊不算隔牆攻擊，打了也是白打。沒有 raycast（測試用的假世界）就當沒擋。
 */
function blockedByBlock(bot, entity) {
    if (!bot.world || typeof bot.world.raycast !== 'function' || !entity.position) return false;
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
    const height = entity.height || 1.8;
    const half = Math.max(0.05, (entity.width || 0.6) / 2 - 0.05);
    const offsets = [[0, 0], [half, 0], [-half, 0], [0, half], [0, -half]];
    for (const ratio of [0.1, 0.5, 0.9]) {
        for (const [dx, dz] of offsets) {
            const point = entity.position.offset(dx, height * ratio, dz);
            const toPoint = point.minus(eye);
            const distance = toPoint.norm();
            if (distance < 0.01) return false;
            const hit = bot.world.raycast(eye, toPoint.scaled(1 / distance), distance);
            const at = hit && (hit.intersect || hit.position.offset(0.5, 0.5, 0.5));
            if (!hit || eye.distanceTo(at) >= distance - 0.05) return false; // 這一點看得到
        }
    }
    return true;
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

module.exports = { blockedByBlock, startAttackLoop, stopAttackLoop, isAttackRunning, resolveAttackTargets, findAttackTarget, isJunkMob, describeNearby, eyeDistance, ATTACK_CONFIG };
