// 殺戮光環（config.KILL_AURA）：
// 1. 手長、多隻：定點擊殺和常駐光環都照這裡的攻擊距離（預設 3.5 格）、一次最多打幾隻（預設 3）。
//    有沒有真的打中看伺服器回的「受傷」事件（damage_event，來源是自己）：
//    超過安全距離（2.9 格）的攻擊連續 failLimit 次沒打中 → 退回安全距離；同時打的第 2 隻以後連續沒打中 → 退回一次打 1 隻。
//    退回時印 LOG，這次開機都用安全設定（重開 BOT 再試）。
// 2. 常駐：一邊做事（整理倉庫、蓋房子、走路）一邊打身邊的敵對生物（史萊姆、殭屍…）。
//    為了不干擾手上的事：不轉頭、不換武器；開著箱子、正在吃東西、觀察者模式時不打；任務的定點擊殺在跑時讓給它。
//    被打會整群反擊、打不贏的（殭屍化豬布林、終界使者、伏守者…，見 attack.js 的 NEVER_CLEAR）不打，玩家不打。
const config = require('../../config');
const { sleep, errorMessage } = require('./utils');

const KILL_AURA_DEFAULTS = {
    enabled: true,     // 常駐光環開不開（手長、多隻的設定定點擊殺一樣會用）
    reach: 3.5,        // 攻擊距離：從眼睛到怪物碰撞箱最近的一點
    safeReach: 2.9,    // 退回用的安全距離（原版 3 格內）
    maxTargets: 3,     // 一次最多打幾隻
    cooldownMs: 650    // 兩輪攻擊的間隔（劍的冷卻約 0.6 秒）
};

const AURA_TIMING = {
    verifyMs: 700,     // 攻擊後等這麼久看伺服器有沒有回「受傷」
    failLimit: 6,      // 連續幾次沒打中就退回
    reportEveryMs: 30000
};

function auraSettings() {
    return { ...KILL_AURA_DEFAULTS, ...(config.KILL_AURA || {}) };
}

// 這次開機的狀態：退回過就一直用安全設定
const state = { reachFallback: false, multiFallback: false, longMisses: 0, extraMisses: 0 };

/** 現在的攻擊距離、一次最多打幾隻（退回過就是安全設定）。 */
function currentReach(settings = auraSettings()) {
    return state.reachFallback ? Math.min(settings.reach, settings.safeReach) : settings.reach;
}
function currentMaxTargets(settings = auraSettings()) {
    return state.multiFallback ? 1 : Math.max(1, settings.maxTargets);
}

/** 測試用：回到剛開機的狀態。 */
function resetAuraState() {
    Object.assign(state, { reachFallback: false, multiFallback: false, longMisses: 0, extraMisses: 0 });
}

/**
 * 從眼睛到怪物碰撞箱最近一點的距離（原版判斷攻擊距離的量法）。
 * 碰撞箱：腳底中心往兩側各 width/2、往上 height；沒有寬度資料就當 0.6 格。
 */
function eyeDistance(bot, entity) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const half = (entity.width ?? 0.6) / 2;
    const height = entity.height ?? 1.8;
    const { x, y, z } = entity.position;
    const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
    const dx = eye.x - clamp(eye.x, x - half, x + half);
    const dy = eye.y - clamp(eye.y, y, y + height);
    const dz = eye.z - clamp(eye.z, z - half, z + half);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** 打得到（reach 內）又符合 match 的生物，近的先，最多 limit 隻。 */
function targetsInReach(bot, match, reach = currentReach(), limit = currentMaxTargets()) {
    const found = [];
    for (const entity of Object.values(bot.entities)) {
        if (!entity || entity === bot.entity || !entity.position || !match(entity)) continue;
        const distance = eyeDistance(bot, entity);
        if (distance <= reach) found.push({ entity, distance });
    }
    return found.sort((a, b) => a.distance - b.distance).slice(0, limit).map((f) => f.entity);
}

// 每個 bot 的「受傷」監聽：攻擊過、還在等結果的 entity id → 那幾次攻擊的紀錄（打中了沒）
const trackers = new WeakMap();

function tracker(bot) {
    let t = trackers.get(bot);
    if (t) return t;
    t = { pending: new Map() };
    if (typeof bot.on === 'function') {
        bot.on('entityHurt', (entity, source) => {
            if (!entity || (source && source !== bot.entity)) return; // 別人打的不算（沒附來源的當成自己打的）
            for (const p of t.pending.get(entity.id) || []) p.hit = true;
        });
    }
    trackers.set(bot, t);
    return t;
}

/** 記一次結果：超過安全距離、或是同時打的第 2 隻以後，連續沒打中就退回。 */
function recordResult({ long, extra, hit }, settings, log) {
    if (long) {
        state.longMisses = hit ? 0 : state.longMisses + 1;
        if (!state.reachFallback && state.longMisses >= AURA_TIMING.failLimit) {
            state.reachFallback = true;
            log(`⚠️ [殺戮光環] 攻擊距離 ${settings.reach} 格連續 ${AURA_TIMING.failLimit} 次沒打中（伺服器可能不接受），這次開機退回 ${settings.safeReach} 格`);
        }
    }
    if (extra) {
        state.extraMisses = hit ? 0 : state.extraMisses + 1;
        if (!state.multiFallback && state.extraMisses >= AURA_TIMING.failLimit) {
            state.multiFallback = true;
            log(`⚠️ [殺戮光環] 同時打 ${settings.maxTargets} 隻，第 2 隻以後連續 ${AURA_TIMING.failLimit} 次沒打中（伺服器可能不接受），這次開機退回一次打 1 隻`);
        }
    }
}

/**
 * 攻擊 targets（照順序），之後背景確認有沒有打中（只有超過安全距離、或第 2 隻以後的才記）。
 * @param {{look?: boolean, log?: Function, settings?: object, verifyMs?: number}} [options] look：先轉頭看第一隻（定點擊殺用；常駐光環不轉頭）
 * @returns {Promise<number>} 送出幾次攻擊
 */
async function strike(bot, targets, { look = false, log = console.log, settings = auraSettings(), verifyMs = AURA_TIMING.verifyMs } = {}) {
    if (targets.length === 0) return 0;
    const t = tracker(bot);
    if (look) await bot.lookAt(targets[0].position.offset(0, (targets[0].height ?? 1.8) * 0.6, 0), true);
    let sent = 0;
    targets.forEach((entity, index) => {
        const long = eyeDistance(bot, entity) > settings.safeReach;
        const extra = index > 0;
        bot.attack(entity);
        sent += 1;
        if (!long && !extra) return;
        // 同一隻在確認前又打了一次（確認時間比冷卻長）：各記各的，受傷事件兩筆都算打中
        const p = { hit: false };
        if (!t.pending.has(entity.id)) t.pending.set(entity.id, new Set());
        t.pending.get(entity.id).add(p);
        setTimeout(() => {
            const waiting = t.pending.get(entity.id);
            if (waiting) {
                waiting.delete(p);
                if (waiting.size === 0) t.pending.delete(entity.id);
            }
            // 怪物不見了（被打死、走遠卸載）就不算，免得誤判
            if (!p.hit && !bot.entities[entity.id]) return;
            recordResult({ long, extra, hit: p.hit }, settings, log);
        }, verifyMs).unref?.();
    });
    return sent;
}

/**
 * 裝上常駐光環。
 * @param {import('mineflayer').Bot} bot
 * @param {{canAttack?: () => boolean}} [hooks] canAttack：回 false 時不打（例如任務的定點擊殺在跑）
 * @returns {{remove: () => void}}
 */
function installKillAura(bot, hooks = {}, options = {}) {
    const settings = options.settings || auraSettings();
    const canAttack = hooks.canAttack || (() => true);
    if (!settings.enabled) return { remove: () => {} };
    let removed = false;
    const counts = new Map();
    let lastReportAt = Date.now();
    const isHostile = (entity) => require('../task/attack').isJunkMob(entity, new Set());

    async function loop() {
        while (!removed) {
            try {
                if (bot.entity && canAttack() && !busy(bot)) {
                    const targets = targetsInReach(bot, isHostile, currentReach(settings), currentMaxTargets(settings));
                    if (targets.length > 0) {
                        await strike(bot, targets, { settings });
                        for (const entity of targets) counts.set(entity.name, (counts.get(entity.name) || 0) + 1);
                    }
                }
                if (counts.size > 0 && Date.now() - lastReportAt >= AURA_TIMING.reportEveryMs) {
                    console.log(`⚔️ [殺戮光環] 最近 ${AURA_TIMING.reportEveryMs / 1000} 秒打了：${[...counts].map(([name, n]) => `${name}×${n}`).join('、')}`);
                    counts.clear();
                    lastReportAt = Date.now();
                }
            } catch (err) {
                console.log(`⚠️ [殺戮光環] 攻擊失敗：${errorMessage(err)}`);
            }
            await sleep(settings.cooldownMs);
        }
    }
    loop();
    console.log(`⚔️ [殺戮光環] 已開啟：一邊做事一邊打 ${currentReach(settings)} 格內的敵對生物，一次最多 ${currentMaxTargets(settings)} 隻（不轉頭、不換武器）`);
    return { remove: () => { removed = true; } };
}

/** 手上在忙、現在打會打斷它：自動吃飯中、開著箱子、正在吃東西或拉弓、觀察者模式。 */
function busy(bot) {
    const eating = require('./autoEat').isEatingNow();
    return eating || Boolean(bot.currentWindow) || Boolean(bot.usingHeldItem) || (bot.game && bot.game.gameMode === 'spectator');
}

module.exports = {
    installKillAura, strike, targetsInReach, eyeDistance, currentReach, currentMaxTargets, auraSettings, resetAuraState, busy,
    KILL_AURA_DEFAULTS, AURA_TIMING
};
