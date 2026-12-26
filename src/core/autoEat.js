// 自動吃飯（常駐，config.AUTO_EAT）：每隔幾秒、血量／飽食度變了就檢查，餓了就吃，吃完換回原本拿的東西。
// 任務、建築、合成、待命都會吃；挖土模式有自己的吃飯步驟、受傷撤退時由撤退流程吃，那時候 canEat() 回 false 讓給它們。
// 正在開箱子時等關了再吃；正在挖方塊時先等它挖完，太餓（≤ urgentFood）就不等了。
const config = require('../../config');
const { notifyMaster, errorMessage, waitForCondition } = require('./utils');
const { findFood } = require('./damageRetreat');

const AUTO_EAT_DEFAULTS = {
    enabled: true,
    hungry: 14,       // 飽食度 ≤ 這個就吃
    hurtFood: 18,     // 受傷（血沒滿）時飽食度 < 這個也吃：飽食度 18 以上才會自己回血
    restockBelow: 16  // 任務做完回基地時牛排少於這個，去裝備區補到一組
};

const AUTO_EAT_TIMING = {
    checkMs: 3000,
    urgentFood: 6,          // 這麼餓了（跑不動、快扣血）挖方塊挖到一半也先吃
    failCooldownMs: 10000,  // 吃失敗（被別的動作換掉手上的東西）等一下再試
    fullHealth: 20,
    restockTarget: 64
};

// 正在吃（模組層，給定點擊殺、殺戮光環看：吃的時候別換武器、別攻擊，不然會打斷吃東西）
let eatingNow = false;
const isEatingNow = () => eatingNow;

function autoEatSettings() {
    return { ...AUTO_EAT_DEFAULTS, ...(config.AUTO_EAT || {}) };
}

/** 現在該不該吃。 */
function needsFood(bot, settings = autoEatSettings(), timing = AUTO_EAT_TIMING) {
    if (typeof bot.food !== 'number') return false;
    if (bot.food <= settings.hungry) return true;
    return typeof bot.health === 'number' && bot.health > 0 && bot.health < timing.fullHealth && bot.food < settings.hurtFood;
}

/** 手上在忙、現在換東西會打斷它：回傳原因；不忙回 null。 */
function busyReason(bot, timing = AUTO_EAT_TIMING) {
    if (bot.currentWindow) return '開著箱子';
    if (bot.usingHeldItem) return '正在用手上的東西';
    if (bot.targetDigBlock && bot.food > timing.urgentFood) return '正在挖方塊';
    return null;
}

/** 吃一個，吃完換回原本拿的東西。成功回傳 true。 */
async function eatOnce(bot, food, label = '自動吃飯') {
    const held = bot.heldItem;
    const before = bot.food;
    await bot.equip(food, 'hand');
    await bot.consume();
    // 吃到一半被打斷（手上的東西被換掉、攻擊）時 consume 照樣結束，但飽食度沒漲：當成失敗
    await waitForCondition(() => bot.food > before, 1000, () => false, 100);
    if (!(bot.food > before)) throw new Error(`吃完飽食度沒變（${before}），可能被打斷了`);
    console.log(`🍖 [${label}] 吃了 ${food.name}（飽食度 ${before} → ${bot.food}、血量 ${Math.round(bot.health)}）`);
    if (held && held.name !== food.name) {
        const back = bot.inventory.items().find((item) => item.type === held.type && item.name === held.name);
        if (back) {
            try {
                await bot.equip(back, 'hand');
            } catch (err) {
                console.log(`⚠️ [${label}] 換回 ${held.name} 失敗：${errorMessage(err)}`);
            }
        }
    }
    return true;
}

/**
 * 裝上常駐的自動吃飯。
 * @param {import('mineflayer').Bot} bot
 * @param {{canEat?: () => boolean}} [hooks] canEat：回 false 時不吃（挖土模式、受傷撤退自己會吃）
 * @param {{settings?: object, timing?: object}} [options] 測試用
 * @returns {{check: () => Promise<boolean>, isEating: () => boolean, remove: () => void}}
 */
function installAutoEat(bot, hooks = {}, options = {}) {
    const settings = options.settings || autoEatSettings();
    const timing = { ...AUTO_EAT_TIMING, ...(options.timing || {}) };
    const canEat = hooks.canEat || (() => true);
    let eating = false;
    let removed = false;
    let noFoodNotified = false;
    let retryAt = 0;

    async function check() {
        if (removed || eating || !settings.enabled || !bot.entity) return false;
        if (!needsFood(bot, settings, timing) || !canEat() || Date.now() < retryAt) return false;
        if (busyReason(bot, timing)) return false;
        const food = findFood(bot);
        if (!food) {
            if (!noFoodNotified) {
                noFoodNotified = true;
                console.log(`⚠️ [自動吃飯] 肚子餓了（飽食度 ${bot.food}），但身上沒有吃的`);
                notifyMaster(bot, `🍖 肚子餓了（飽食度 ${bot.food}），身上沒有吃的，請補牛排（裝備區箱子放牛排，任務做完回基地會自己拿）。`);
            }
            return false;
        }
        noFoodNotified = false;
        eating = true;
        eatingNow = true;
        try {
            return await eatOnce(bot, food);
        } catch (err) {
            retryAt = Date.now() + timing.failCooldownMs;
            console.log(`⚠️ [自動吃飯] 吃東西失敗：${errorMessage(err)}，${timing.failCooldownMs / 1000} 秒後再試`);
            return false;
        } finally {
            eating = false;
            eatingNow = false;
        }
    }

    const run = () => { check().catch(() => {}); };
    const timer = setInterval(run, timing.checkMs);
    if (typeof timer.unref === 'function') timer.unref();
    bot.on('health', run);
    if (settings.enabled) console.log(`🍖 [自動吃飯] 已開啟：飽食度 ≤ ${settings.hungry}（受傷時 < ${settings.hurtFood}）就吃`);

    return {
        check,
        isEating: () => eating,
        remove: () => {
            removed = true;
            clearInterval(timer);
            bot.removeListener('health', run);
        }
    };
}

function steakCount(bot) {
    return bot.inventory.items().filter((item) => item.name === 'cooked_beef').reduce((sum, item) => sum + item.count, 0);
}

/**
 * 在基地時補牛排：少於 restockBelow 就去「裝備區」箱子拿到 restockTarget。找不到箱子、沒牛排只印出來不擋流程。
 * @returns {Promise<boolean>} 補了（或本來就夠）
 */
async function restockFood(bot, isActive = () => Boolean(bot.entity), settings = autoEatSettings(), timing = AUTO_EAT_TIMING) {
    if (!settings.enabled) return true;
    const have = steakCount(bot);
    if (have >= settings.restockBelow) return true;
    const { findSignChest, runChestTransaction } = require('../mining/signChest');
    let found;
    try {
        found = findSignChest(bot, config.SUPPLY_SIGN_KEYWORD);
    } catch (err) {
        console.log(`⚠️ [自動吃飯] 找裝備區箱子出錯：${errorMessage(err)}`);
        return false;
    }
    if (!found.chest) {
        console.log(`⚠️ [自動吃飯] 牛排剩 ${have} 個，附近找不到裝備區箱子補：${found.reason}`);
        return false;
    }
    const want = timing.restockTarget - have;
    const result = await runChestTransaction(bot, found.chest, {
        label: '補牛排',
        isCancelled: () => !isActive(),
        isDone: () => steakCount(bot) >= settings.restockBelow,
        work: async (chest) => {
            const steaks = chest.containerItems().filter((item) => item.name === 'cooked_beef');
            const stock = steaks.reduce((sum, item) => sum + item.count, 0);
            if (stock === 0) return '裝備區箱子沒有牛排了';
            const amount = Math.min(want, stock);
            console.log(`📥 [自動吃飯] 牛排剩 ${have} 個，從裝備區拿 ${amount} 個`);
            await chest.withdraw(steaks[0].type, null, amount);
            return undefined;
        }
    });
    if (!result.ok) console.log(`⚠️ [自動吃飯] 補牛排失敗：${result.reason}`);
    return steakCount(bot) >= settings.restockBelow;
}

module.exports = { installAutoEat, restockFood, isEatingNow, needsFood, busyReason, autoEatSettings, steakCount, AUTO_EAT_TIMING };
