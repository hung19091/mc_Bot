// 修補附魔（config.MEND_REPAIR）：任務結束、借的東西還完之後，檢查身上的工具／武器／盔甲，
// 有「修補」附魔、耐久剩不到一半的，就 /warp 到經驗農場原地站著吸經驗修好，修完照常回家。
//
// 修補只修「拿在主手、副手、穿在身上」的東西（原版規則），背包裡的不會修：
// 所以把最磨損的兩樣拿在主手和副手，修滿就換下一樣；盔甲那格沒穿東西就穿上去（拿在手上也會修）。
// 站了 1 分鐘耐久完全沒動（人太多搶經驗、農場壞了）就放棄：回裝備區把磨損的換成箱子裡耐久比較好的，
// 任務繼續；放棄後 30 分鐘內不再去，免得每個任務結束都白跑一趟。
const config = require('../../config');
const { sleep, errorMessage } = require('../core/utils');
const { wearSlotOf } = require('../core/inventoryActions');
const { warpHome } = require('./home');
const { positionText } = require('./shared');

const MEND_CONFIG = {
    wornRatio: 0.5,                 // 耐久剩不到這個比例才去修
    noProgressMs: 60 * 1000,        // 站這麼久耐久完全沒動就放棄
    maxMs: 20 * 60 * 1000,          // 最多站這麼久（還沒修滿也走，不要一直卡在農場）
    checkEveryMs: 2000,
    reportEveryMs: 60 * 1000,
    retryAfterGiveUpMs: 30 * 60 * 1000,
    movedAwayDistance: 16,          // 站著時被拉離這麼遠（受傷撤退、被傳走）就不修了
    actionPauseMs: 300
};

const ARMOR_SLOT = { head: 5, torso: 6, legs: 7, feet: 8 };
const ARMOR_DEST = { 5: 'head', 6: 'torso', 7: 'legs', 8: 'feet' };
const OFFHAND_SLOT = 45;
const isArmorSlot = (slot) => slot >= 5 && slot <= 8;

// 測試換得掉
const deps = {
    warp: (...args) => warpHome(...args),
    findSupplyChest: (bot) => require('../mining/signChest').findSignChest(bot, config.SUPPLY_SIGN_KEYWORD),
    runChestTransaction: (...args) => require('../mining/signChest').runChestTransaction(...args)
};

const state = { gaveUpAt: 0 };

function mendSettings() {
    return { enabled: false, warp: '', ...(config.MEND_REPAIR || {}) };
}

/** 剩下的耐久（0–max）。 */
function remaining(item) {
    const max = item.maxDurability || 0;
    return Math.max(0, max - (Number(item.durabilityUsed) || 0));
}

function hasMending(item) {
    try {
        return Array.isArray(item.enchants)
            && item.enchants.some((e) => String(e && e.name).replace(/^minecraft:/, '') === 'mending');
    } catch {
        return false;
    }
}

const isMendable = (item) => Boolean(item && item.maxDurability > 0 && hasMending(item));
const needsMend = (item) => isMendable(item) && remaining(item) < item.maxDurability;

/** 身上（盔甲格、背包、快捷欄、副手）所有有修補附魔、有耐久的東西。 */
function mendingItems(bot) {
    const result = [];
    bot.inventory.slots.forEach((item, slot) => {
        if (slot < 5 || !isMendable(item)) return;
        result.push({ item, slot, name: item.name, remaining: remaining(item), max: item.maxDurability });
    });
    return result;
}

const ratioOf = (entry) => entry.remaining / entry.max;

/** 耐久剩不到 ratio 的修補裝備。 */
function wornMending(bot, ratio = MEND_CONFIG.wornRatio) {
    return mendingItems(bot).filter((entry) => ratioOf(entry) < ratio);
}

/** 修補裝備總共還差多少耐久（拿來看有沒有在修）。 */
const missingDurability = (bot) => mendingItems(bot).reduce((sum, entry) => sum + entry.max - entry.remaining, 0);

const describe = (entries) => entries.map((e) => `${e.name} ${e.remaining}/${e.max}`).join('、');

const heldSlot = (bot) => 36 + (bot.quickBarSlot || 0);

/**
 * 把要修的東西放到會修的位置：盔甲那格空著就穿上；主手、副手拿的不是要修的，就換成最磨損的那樣。
 */
async function arrange(bot) {
    for (const entry of mendingItems(bot)) {
        if (!needsMend(entry.item) || isArmorSlot(entry.slot)) continue;
        const wear = wearSlotOf(entry.name);
        if (!wear || bot.inventory.slots[ARMOR_SLOT[wear]]) continue;
        await bot.equip(entry.item, wear);
        await sleep(MEND_CONFIG.actionPauseMs);
    }
    for (const [dest, slotOf] of [['hand', () => heldSlot(bot)], ['off-hand', () => OFFHAND_SLOT]]) {
        if (needsMend(bot.inventory.slots[slotOf()])) continue;
        const busy = new Set([heldSlot(bot), OFFHAND_SLOT]);
        const next = mendingItems(bot)
            .filter((entry) => needsMend(entry.item) && !isArmorSlot(entry.slot) && !busy.has(entry.slot))
            .sort((a, b) => ratioOf(a) - ratioOf(b))[0];
        if (!next) continue;
        await bot.equip(next.item, dest);
        await sleep(MEND_CONFIG.actionPauseMs);
    }
}

/**
 * 原地站著等修補，直到全部修滿、太久沒動靜、或被傳走。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function standAndMend(bot, isActive, timing = {}) {
    const settings = { ...MEND_CONFIG, ...timing };
    const start = bot.entity.position.clone();
    const since = Date.now();
    let best = missingDurability(bot);
    let lastProgressAt = since;
    let lastReportAt = since;
    const startMissing = best;

    while (isActive()) {
        if (bot.entity.position.distanceTo(start) > settings.movedAwayDistance) {
            return { ok: false, reason: `站著修的時候被傳走了（現在在 ${positionText(bot)}）` };
        }
        try {
            await arrange(bot);
        } catch (err) {
            console.log(`⚠️ [修補] 換手上的裝備失敗：${errorMessage(err)}`);
        }
        const missing = missingDurability(bot);
        if (missing === 0) return { ok: true };
        const now = Date.now();
        if (missing < best) {
            best = missing;
            lastProgressAt = now;
        }
        if (now - lastProgressAt >= settings.noProgressMs) {
            return { ok: false, reason: `站了 ${Math.round(settings.noProgressMs / 1000)} 秒耐久完全沒動（可能人太多或農場有問題）` };
        }
        if (now - since >= settings.maxMs) {
            const worn = wornMending(bot, settings.wornRatio);
            if (worn.length === 0) return { ok: true, partial: true };
            return { ok: false, reason: `站了 ${Math.round(settings.maxMs / 60000)} 分鐘還有沒修到一半的：${describe(worn)}` };
        }
        if (now - lastReportAt >= settings.reportEveryMs) {
            lastReportAt = now;
            console.log(`🔧 [修補] 修了 ${startMissing - missing}/${startMissing} 點耐久，還在：${describe(mendingItems(bot).filter((e) => e.remaining < e.max))}`);
        }
        await sleep(settings.checkEveryMs);
    }
    return { ok: false, reason: 'cancelled' };
}

/** 箱子視窗裡，背包那段（不含盔甲格）的格子範圍。 */
function inventoryRange(window) {
    return [window.inventoryStart, window.inventoryEnd ?? window.slots.length];
}

/**
 * 開著的裝備區箱子：身上每件磨損的修補裝備，箱子裡有同種、耐久比例比較好（至少一半）的就換：
 * 先把磨損的 Shift 點進箱子，再把最好的那件 Shift 點出來。
 * @returns {Promise<string[]>} 換了哪些（說明文字）
 */
async function swapInChest(bot, window, ratio = MEND_CONFIG.wornRatio) {
    const swapped = [];
    const [invStart, invEnd] = inventoryRange(window);
    const mine = window.slots
        .map((item, slot) => ({ item, slot }))
        .filter(({ item, slot }) => slot >= invStart && slot < invEnd && isMendable(item) && remaining(item) / item.maxDurability < ratio);
    for (const { item, slot } of mine) {
        const myRatio = remaining(item) / item.maxDurability;
        const better = window.slots
            .map((entry, s) => ({ entry, s }))
            .filter(({ entry, s }) => s < invStart && entry && entry.name === item.name && entry.maxDurability > 0)
            .map(({ entry, s }) => ({ entry, s, r: remaining(entry) / entry.maxDurability }))
            .filter(({ r }) => r > myRatio && r >= ratio)
            .sort((a, b) => b.r - a.r)[0];
        if (!better) {
            console.log(`🔧 [修補] 裝備區沒有比身上這把好的 ${item.name}（${remaining(item)}/${item.maxDurability}），先用著`);
            continue;
        }
        await bot.clickWindow(slot, 0, 1);
        await sleep(MEND_CONFIG.actionPauseMs);
        await bot.clickWindow(better.s, 0, 1);
        await sleep(MEND_CONFIG.actionPauseMs);
        swapped.push(`${item.name} ${remaining(item)}/${item.maxDurability} → ${remaining(better.entry)}/${better.entry.maxDurability}`);
    }
    return swapped;
}

/** 放棄修補後：回基地，在裝備區箱子把磨損的換成耐久好一點的（穿著的盔甲先脫下來，換完再穿回去）。 */
async function swapAtSupply(bot, isActive) {
    if (!config.WARP_BASE_COMMAND) return [];
    const arrived = await deps.warp(bot, isActive, { command: config.WARP_BASE_COMMAND, label: '回裝備區換耐久好一點的' });
    if (!arrived || !isActive()) return [];
    const { chest: chestBlock, reason } = deps.findSupplyChest(bot);
    if (!chestBlock) {
        console.log(`⚠️ [修補] 找不到裝備區箱子，換不了：${reason}`);
        return [];
    }

    const takenOff = [];
    for (const entry of wornMending(bot)) {
        const dest = entry.slot === OFFHAND_SLOT ? 'off-hand' : ARMOR_DEST[entry.slot];
        if (!dest) continue;
        try {
            await bot.unequip(dest);
            await sleep(MEND_CONFIG.actionPauseMs);
            if (dest !== 'off-hand') takenOff.push(dest);
        } catch (err) {
            console.log(`⚠️ [修補] 脫下 ${entry.name} 失敗：${errorMessage(err)}`);
        }
    }

    let swapped = [];
    let done = false;
    const result = await deps.runChestTransaction(bot, chestBlock, {
        label: '換裝備',
        isCancelled: () => !isActive(),
        isDone: () => done,
        work: async (window) => {
            swapped = await swapInChest(bot, window);
            done = true;
        }
    });
    if (!result.ok && result.reason !== 'cancelled') console.log(`⚠️ [修補] 裝備區箱子沒換成：${result.reason}`);

    // 脫下來的那幾格，穿回身上耐久最好的那件
    for (const dest of takenOff) {
        const best = bot.inventory.items()
            .filter((item) => wearSlotOf(item.name) === dest && item.maxDurability > 0)
            .sort((a, b) => remaining(b) / b.maxDurability - remaining(a) / a.maxDurability)[0];
        if (!best || bot.inventory.slots[ARMOR_SLOT[dest]]) continue;
        try {
            await bot.equip(best, dest);
            await sleep(MEND_CONFIG.actionPauseMs);
        } catch (err) {
            console.log(`⚠️ [修補] 穿回 ${best.name} 失敗：${errorMessage(err)}`);
        }
    }
    return swapped;
}

/**
 * 任務結束後呼叫：有磨損的修補裝備就去經驗農場修；修不動就回裝備區換好一點的。
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 * @param {{notify?: (text: string) => void, timing?: object}} [options]
 * @returns {Promise<'off'|'none'|'cooldown'|'repaired'|'gave-up'|'cancelled'>}
 */
async function mendAfterTask(bot, isActive, { notify, timing = {} } = {}) {
    const settings = mendSettings();
    if (!settings.enabled || !settings.warp) return 'off';
    const worn = wornMending(bot);
    if (worn.length === 0) return 'none';
    const sinceGiveUp = Date.now() - state.gaveUpAt;
    const retryMs = timing.retryAfterGiveUpMs ?? MEND_CONFIG.retryAfterGiveUpMs;
    if (state.gaveUpAt && sinceGiveUp < retryMs) {
        console.log(`🔧 [修補] ${describe(worn)} 耐久不到一半，但剛才修不動放棄過，${Math.ceil((retryMs - sinceGiveUp) / 60000)} 分鐘後才再去修`);
        return 'cooldown';
    }

    console.log(`🔧 [修補] 耐久不到一半：${describe(worn)}，去經驗農場站著修：${settings.warp}`);
    const offhandBefore = bot.inventory.slots[OFFHAND_SLOT] ? bot.inventory.slots[OFFHAND_SLOT].name : null;
    const arrived = await deps.warp(bot, isActive, { command: settings.warp, label: '去經驗農場修補', notify });
    if (!isActive()) return 'cancelled';
    const result = arrived ? await standAndMend(bot, isActive, timing) : { ok: false, reason: `${settings.warp} 沒傳送成功` };
    if (!isActive()) return 'cancelled';
    await restoreOffhand(bot, offhandBefore);

    if (result.ok) {
        const left = mendingItems(bot).filter((e) => e.remaining < e.max);
        console.log(`✅ [修補] 修好了${result.partial ? `（站太久先走，還沒滿：${describe(left)}）` : ''}`);
        return 'repaired';
    }

    state.gaveUpAt = Date.now();
    console.log(`⚠️ [修補] 暫停修補：${result.reason}。回裝備區換耐久好一點的，任務繼續`);
    const swapped = await swapAtSupply(bot, isActive);
    const text = `🔧 修補暫停：${result.reason}。${swapped.length > 0 ? `已在裝備區換掉：${swapped.join('、')}` : '裝備區沒有更好的可以換，先用著'}；任務繼續，30 分鐘後再試著修。`;
    console.log(`📨 [修補] ${text}`);
    if (notify) notify(text);
    return 'gave-up';
}

/** 副手原本拿的東西（盾牌、圖騰…）被換成要修的，修完拿回來。 */
async function restoreOffhand(bot, name) {
    if (!name) return;
    const current = bot.inventory.slots[OFFHAND_SLOT];
    if (current && current.name === name) return;
    const item = bot.inventory.items().find((entry) => entry.name === name);
    if (!item) return;
    try {
        await bot.equip(item, 'off-hand');
    } catch (err) {
        console.log(`⚠️ [修補] 副手拿回 ${name} 失敗：${errorMessage(err)}`);
    }
}

module.exports = {
    mendAfterTask, standAndMend, swapInChest, wornMending, hasMending, arrange,
    MEND_CONFIG, deps, _state: state
};
