// 控制台背包畫面的右鍵選單：丟掉、丟一個、拿到手上、放副手、穿上、脫下、使用（吃）。
// slot 是背包視窗的格子編號（5~8 盔甲、9~35 背包、36~44 快捷欄、45 副手），跟 panelBridge.collectInventory 一樣。
const { errorMessage, sleep } = require('./utils');

const INVENTORY_ACTIONS = ['toss', 'tossOne', 'hand', 'offhand', 'wear', 'unequip', 'use'];
const ARMOR_SLOTS = { 5: 'head', 6: 'torso', 7: 'legs', 8: 'feet', 45: 'off-hand' };

/** 這件東西穿在哪裡（不是盔甲回傳 null）。 */
function wearSlotOf(name) {
    if (/_helmet$|^turtle_helmet$|_head$|^carved_pumpkin$/.test(name)) return 'head';
    if (/_chestplate$|^elytra$/.test(name)) return 'torso';
    if (/_leggings$/.test(name)) return 'legs';
    if (/_boots$/.test(name)) return 'feet';
    return null;
}

/**
 * 這格可以做哪些事（網頁選單用同一套規則，這裡再檢查一次）。
 * @param {{name: string}} item
 * @param {number} slot
 * @param {{isFood?: boolean}} [info]
 */
function allowedActions(item, slot, { isFood = false } = {}) {
    if (!item) return [];
    const actions = ['toss'];
    if (item.count > 1) actions.push('tossOne');
    if (ARMOR_SLOTS[slot]) return [...actions, 'unequip'];
    actions.push('hand', 'offhand');
    if (wearSlotOf(item.name)) actions.push('wear');
    if (isFood) actions.push('use');
    return actions;
}

const isFoodItem = (bot, name) => Boolean(bot.registry && bot.registry.foodsByName && bot.registry.foodsByName[name]);

/**
 * 執行一個背包動作。結果印在小黑窗（控制台記錄也看得到）。
 * @param {import('mineflayer').Bot} bot
 * @param {{action: string, slot: number, name?: string}} request name：網頁看到的物品，跟現在那格不一樣就不做（背包剛好變了）
 * @returns {Promise<{ok: boolean, text: string}>}
 */
async function runInventoryAction(bot, { action, slot, name }) {
    const done = (ok, text) => {
        console.log(`${ok ? '🎒' : '⚠️'} [背包] ${text}`);
        return { ok, text };
    };
    if (!INVENTORY_ACTIONS.includes(action) || !Number.isInteger(slot) || slot < 5 || slot > 45) return done(false, `不認得的背包動作：${action} ${slot}`);
    if (bot.currentWindow) return done(false, 'BOT 正在開箱子或工作台，等它關掉再操作背包');
    const item = bot.inventory.slots[slot];
    if (!item) return done(false, `第 ${slot} 格是空的`);
    if (name && item.name !== name) return done(false, `第 ${slot} 格已經變成 ${item.name}（不是 ${name}），背包剛好變了，沒有動作`);
    if (!allowedActions(item, slot, { isFood: isFoodItem(bot, item.name) }).includes(action)) return done(false, `${item.name} 不能做這個動作（${action}）`);
    const label = `${item.name}×${item.count}`;
    try {
        switch (action) {
            case 'toss':
                await bot.tossStack(item);
                return done(true, `丟掉 ${label}`);
            case 'tossOne':
                await bot.toss(item.type, item.metadata, 1);
                return done(true, `丟掉 1 個 ${item.name}`);
            case 'hand':
                await bot.equip(item, 'hand');
                return done(true, `拿到手上：${item.name}`);
            case 'offhand':
                await bot.equip(item, 'off-hand');
                return done(true, `放到副手：${item.name}`);
            case 'wear':
                await bot.equip(item, wearSlotOf(item.name));
                return done(true, `穿上 ${item.name}`);
            case 'unequip':
                await bot.unequip(ARMOR_SLOTS[slot]);
                return done(true, `脫下 ${item.name}，放回背包`);
            case 'use':
                await bot.equip(item, 'hand');
                await sleep(100);
                await bot.consume();
                return done(true, `吃了 ${item.name}（飽食度 ${bot.food}）`);
            default:
                return done(false, `不認得的背包動作：${action}`);
        }
    } catch (err) {
        return done(false, `${label} 沒有${{ toss: '丟掉', tossOne: '丟掉', hand: '拿到手上', offhand: '放到副手', wear: '穿上', unequip: '脫下', use: '吃' }[action]}：${errorMessage(err)}`);
    }
}

module.exports = { runInventoryAction, allowedActions, wearSlotOf, INVENTORY_ACTIONS };
