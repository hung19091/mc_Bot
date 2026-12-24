// 受傷撤退（保護本尊帳號，config.DAMAGE_RETREAT / bots.js 的 retreatOnDamage）：
// 只要掉一次血就停下手邊的事 → 先 /rtp 隨機傳送離開危險的地方（虛空、怪、岩漿…）→ 傳送回基地 → 任務模式送 /qskip 跳過 → 吃到飽食度滿、血回滿 → 繼續原本在做的事。
// 停下、恢復哪個模式由 index.js 傳進來的 pauseActivity 決定，這裡只管撤退流程。
const config = require('../../config');
const { haltBot, sleep, notifyMaster, errorMessage } = require('./utils');

const RETREAT_DEFAULTS = {
    enabled: false,
    warp: config.WARP_BASE_COMMAND,
    escape: '/rtp',          // 回基地前先送這個離開危險的地方；空字串就不送
    qskip: true,
    healWaitMaxMs: 5 * 60 * 1000
};

const RETREAT_TIMING = {
    teleportWaitMs: config.TELEPORT_WAIT_MS,
    escapeWaitMs: 6000,  // 送了 /rtp 等傳送最多等這麼久（被傳走就馬上繼續）
    escapeSettleMs: 500, // 被傳走後再等一下才送回基地的指令
    loginGraceMs: 5000,  // 剛登入、重生時血量會跳動，這段時間不算受傷
    qskipWaitMs: 2000,
    pollMs: 1000,
    maxEatFailures: 3,
    fullFood: 20,
    fullHealth: 20
};

// 吃了有壞處（中毒、飢餓、亂傳送）的食物不吃
const BAD_FOODS = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chorus_fruit', 'suspicious_stew']);

/** config.js 的 DAMAGE_RETREAT 加上控制台給的 MC_BOT_RETREAT_ON_DAMAGE（bots.js 每個 BOT 分開設）。 */
function retreatSettings(env = process.env) {
    const settings = { ...RETREAT_DEFAULTS, ...(config.DAMAGE_RETREAT || {}) };
    if (env.MC_BOT_RETREAT_ON_DAMAGE === '1') settings.enabled = true;
    if (env.MC_BOT_RETREAT_ON_DAMAGE === '0') settings.enabled = false;
    return settings;
}

/** 背包裡可以吃的東西，牛排優先，其次補最多飽食度的。 */
function findFood(bot) {
    const foods = (bot.registry && bot.registry.foodsByName) || {};
    const edible = bot.inventory.items().filter((item) => (foods[item.name] || item.name === 'cooked_beef') && !BAD_FOODS.has(item.name));
    if (edible.length === 0) return null;
    const points = (item) => (item.name === 'cooked_beef' ? 100 : (foods[item.name] && foods[item.name].foodPoints) || 0);
    return edible.sort((a, b) => points(b) - points(a))[0];
}

/** 身上沒吃的：去「裝備區」箱子拿一組牛排（撤退回的就是基地）。 */
async function takeSteakFromSupply(bot) {
    const { findSignChest, runChestTransaction } = require('../mining/signChest');
    let found;
    try {
        found = findSignChest(bot, config.SUPPLY_SIGN_KEYWORD);
    } catch (err) {
        console.log(`⚠️ [受傷撤退] 找裝備區箱子出錯：${errorMessage(err)}`);
        return false;
    }
    const { chest: chestBlock, reason } = found;
    if (!chestBlock) {
        console.log(`⚠️ [受傷撤退] 身上沒吃的，也找不到裝備區箱子：${reason}`);
        return false;
    }
    const result = await runChestTransaction(bot, chestBlock, {
        label: '受傷撤退拿牛排',
        isCancelled: () => !bot.entity,
        isDone: () => Boolean(findFood(bot)),
        work: async (chest) => {
            const steaks = chest.containerItems().filter((item) => item.name === 'cooked_beef');
            if (steaks.length === 0) return '裝備區箱子沒有牛排了';
            const amount = Math.min(64, steaks.reduce((sum, item) => sum + item.count, 0));
            console.log(`📥 [受傷撤退] 從裝備區拿牛排 x${amount}`);
            await chest.withdraw(steaks[0].type, null, amount);
            return undefined;
        }
    });
    if (!result.ok) console.log(`⚠️ [受傷撤退] 拿牛排失敗：${result.reason}`);
    return Boolean(findFood(bot));
}

/**
 * 吃到飽食度滿、等血回滿（回血要飽食度 18 以上，等的時候餓了再吃）。等超過 healWaitMaxMs 就照樣出發。
 * @returns {Promise<{healed: boolean, noFood: boolean}>}
 */
async function eatAndHeal(bot, settings, isActive, timing = RETREAT_TIMING) {
    const deadline = Date.now() + settings.healWaitMaxMs;
    let triedSupply = false;
    let failures = 0;
    let noFood = false;
    while (isActive() && Date.now() < deadline) {
        const fed = bot.food >= timing.fullFood;
        if (fed && bot.health >= timing.fullHealth) return { healed: true, noFood };
        if (!fed && failures < timing.maxEatFailures) {
            let food = findFood(bot);
            if (!food && !triedSupply) {
                triedSupply = true;
                await takeSteakFromSupply(bot);
                food = findFood(bot);
            }
            if (food) {
                try {
                    console.log(`🍖 [受傷撤退] 吃 ${food.name}（飽食度 ${bot.food}、血量 ${bot.health}）`);
                    await bot.equip(food, 'hand');
                    await bot.consume();
                    continue;
                } catch (err) {
                    failures += 1;
                    console.log(`⚠️ [受傷撤退] 吃東西失敗：${errorMessage(err)}`);
                }
            } else if (!noFood) {
                noFood = true;
                console.log('⚠️ [受傷撤退] 身上沒有吃的，只能等血慢慢回');
            }
        }
        await sleep(timing.pollMs);
    }
    return { healed: bot.health >= timing.fullHealth, noFood };
}

/**
 * 監聽掉血，開著時觸發撤退。
 * @param {import('mineflayer').Bot} bot
 * @param {{pauseActivity: () => {mode: string, resume?: (bot: any) => void}}} hooks
 *   pauseActivity：停下目前在做的事，回傳原本的模式和恢復它的函式
 * @param {{settings?: object, timing?: object}} [options] 測試用
 * @returns {{isRetreating: () => boolean, pausedMode: () => string|null, remove: () => void}}
 */
/**
 * 先隨機傳送（/rtp）離開現在的位置：在虛空、怪堆、岩漿裡等 /warp 倒數可能就死了；
 * 而且分流會記住離開時的位置，從危險的地方直接 /warp 走，下次切回這個分流又回到那裡（例如一直掉進虛空）。
 * 等到被傳走（或等滿 escapeWaitMs，例如 /rtp 冷卻中）就繼續。
 */
async function escapeDanger(bot, command, timing, isActive) {
    console.log(`🌀 [受傷撤退] 先 ${command} 離開危險的地方`);
    let moved = false;
    const onMove = () => { moved = true; };
    bot.on('forcedMove', onMove);
    try {
        bot.chat(command);
        const since = Date.now();
        while (!moved && isActive() && Date.now() - since < timing.escapeWaitMs) await sleep(Math.min(100, timing.escapeWaitMs));
    } finally {
        bot.removeListener('forcedMove', onMove);
    }
    if (moved) {
        const p = bot.entity && bot.entity.position;
        console.log(`🌀 [受傷撤退] ${command} 傳送到${p ? ` (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` : '別的地方'}，接著回基地`);
        await sleep(timing.escapeSettleMs);
    } else {
        console.log(`⚠️ [受傷撤退] ${command} 等了 ${timing.escapeWaitMs / 1000} 秒沒被傳走（冷卻中？），直接回基地`);
    }
}

function installDamageRetreat(bot, hooks, options = {}) {
    const settings = options.settings || retreatSettings();
    const timing = { ...RETREAT_TIMING, ...(options.timing || {}) };
    let lastHealth = typeof bot.health === 'number' ? bot.health : timing.fullHealth;
    let graceUntil = Date.now() + timing.loginGraceMs;
    let retreating = false;
    let removed = false;
    let paused = null; // 撤退中：原本在做的事（斷線重連時 index.js 用來恢復）

    const isActive = () => !removed && Boolean(bot.entity);

    async function retreat(from, to) {
        retreating = true;
        paused = { mode: 'idle' };
        try {
            paused = hooks.pauseActivity() || paused;
            haltBot(bot);
            if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
            console.log(`🩹 [受傷撤退] 血量 ${from} → ${to}，停下${paused.mode === 'idle' ? '' : `（${paused.mode}）`}回基地：${settings.warp}`);
            notifyMaster(bot, `🩹 受傷了（血量 ${from} → ${to}），回基地補滿再出發。`);
            // 觀察者模式（/cgm 穿牆中）先切回來再傳送，不然在牆裡切回來會窒息
            const left = await require('../build/spectator').leaveBeforeSwitch(bot, '受傷撤退');
            if (!left.ok) {
                notifyMaster(bot, `❌ 受傷了但還在觀察者模式、切不回來（${left.reason}），先不傳送。`);
                return;
            }
            if (settings.escape) await escapeDanger(bot, settings.escape, timing, isActive);
            if (!isActive()) return;
            bot.chat(settings.warp);
            await sleep(timing.teleportWaitMs);
            if (!isActive()) return;
            if (settings.qskip && paused.mode === 'task') {
                console.log('⏭️ [受傷撤退] 跳過目前的任務：/qskip');
                bot.chat('/qskip');
                await sleep(timing.qskipWaitMs);
            }
            const { healed, noFood } = await eatAndHeal(bot, settings, isActive, timing);
            if (!isActive()) return;
            const status = `血量 ${bot.health}、飽食度 ${bot.food}`;
            if (healed) {
                console.log(`✅ [受傷撤退] 補滿了（${status}），繼續`);
            } else {
                console.log(`⚠️ [受傷撤退] 等了 ${settings.healWaitMaxMs / 60000} 分鐘沒回滿（${status}），照樣繼續`);
                notifyMaster(bot, `⚠️ 受傷撤退等了 ${settings.healWaitMaxMs / 60000} 分鐘沒回滿（${status}${noFood ? '，身上沒吃的' : ''}），照樣繼續。`);
            }
        } catch (err) {
            console.log(`❌ [受傷撤退] 撤退途中出錯：${errorMessage(err)}`);
        } finally {
            const resume = paused.resume;
            retreating = false;
            paused = null;
            lastHealth = typeof bot.health === 'number' ? bot.health : lastHealth;
            if (isActive() && typeof resume === 'function') resume(bot);
        }
    }

    const onHealth = () => {
        const health = bot.health;
        if (typeof health !== 'number') return;
        const before = lastHealth;
        lastHealth = health;
        if (!settings.enabled || retreating || health >= before || health <= 0) return;
        if (Date.now() < graceUntil) return;
        retreat(before, health);
    };
    const onSpawn = () => {
        graceUntil = Date.now() + timing.loginGraceMs;
        lastHealth = typeof bot.health === 'number' ? bot.health : timing.fullHealth;
    };

    bot.on('health', onHealth);
    bot.on('spawn', onSpawn);
    if (settings.enabled) console.log(`🩹 [受傷撤退] 已開啟：掉血就 ${settings.warp}${settings.qskip ? '、任務 /qskip' : ''}，吃飽回滿血再出發`);
    return {
        isRetreating: () => retreating,
        pausedMode: () => (paused ? paused.mode : null),
        remove: () => {
            removed = true;
            bot.removeListener('health', onHealth);
            bot.removeListener('spawn', onSpawn);
        }
    };
}

module.exports = { installDamageRetreat, retreatSettings, findFood, eatAndHeal, RETREAT_TIMING };
