// 原地合成（{ craft: '物品' } 單獨一步）：站著不動，素材自己送上門（機器輸出、別人丟過來）會自動撿起，
// 材料夠就合成（背包 2×2，或身上有工作台時用隨身工作台 3×3），直到任務結束。給「合成物品時消耗 ○○」這類任務用。
// 跟 dig 的 craft 不一樣：這裡不挖、不走動；要定點請在前面用 stay（被推開會踏回來）。
//
// whenFull: true 等背包全滿、或身上材料已經夠任務還差的量（側邊欄「消耗 玄武岩 0 / 256」）才合成（一次合一大批）；away: '/back' 合成前先送這個指令離開出料口，
// 合成完再送一次回來（/back 來回）。去、回要用不同指令時加 back：
// away: '/warp 你的基地', back: '/back' → 傳送回基地合成，合成完 /back 回到出料口。素材流得很快時，邊流進來邊合成會讓背包塞滿、熔爐沒地方放，合成一直失敗。
const config = require('../../config');
const { sleep, errorMessage } = require('../core/utils');
const { craftAll, openTableMovingAround } = require('./harvest');
const { syncInventory } = require('./inventoryCraft');
const { setStandPaused } = require('./stand');
const { readTask } = require('./shared');
const { tossJunkElsewhere } = require('../mining/storage');

const CRAFT_CONFIG = {
    checkEveryMs: 1000,
    reportEveryMs: 60000,
    teleportWaitMs: config.TELEPORT_WAIT_MS,
    maxRoundsAway: 20,      // 離開去合成時，最多連續合成幾輪（每輪最多 16 批）
    awayFailCooldownMs: 60000, // 離開去合成卻一份都沒合成，隔這麼久再試，免得一直 /back 來回
    syncEveryMs: 60000,     // 等素材時，每隔這麼久跟伺服器對一次背包（BOT 以為的背包可能跟實際不一樣）
    idleCraftMs: 180000,    // whenFull 時背包這麼久都沒變化（素材沒在進來），材料夠就不等滿、先去合成
    fullStuckMs: 30000,     // 背包滿了又沒材料合成（什麼都撿不到）持續這麼久，就傳送去丟雜物
    fullTossRetryMs: 300000 // 身上沒有雜物可丟時，隔這麼久再看一次（免得一直傳送）
};

let generation = 0;
let running = false;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{item: string, whenFull?: boolean, away?: string, back?: string}} options
 *   item：要合成的物品（例如 polished_basalt）；whenFull：背包全滿才合成；away：合成前送的傳送指令（例如 '/back'）；
 *   back：合成完回來送的指令，沒寫就跟 away 一樣
 * @returns {boolean}
 */
function startCraftLoop(bot, { item, whenFull = false, away = null, back = null }) {
    back = back || away;
    stopCraftLoop();
    if (!bot.registry.itemsByName[item]) {
        console.log(`❌ [原地合成] 物品名稱有誤：${item}`);
        return false;
    }
    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`🔨 [原地合成] 站在原地等素材，${whenFull ? '背包滿了或材料夠任務用' : '夠了'}就${away ? `送 ${away} 離開去` : ''}合成 ${item}`);

    craftLoop(bot, { item, whenFull, away, back }, isActive)
        .catch((err) => console.error('❌ [原地合成] 意外結束：', errorMessage(err)))
        .finally(() => {
            setStandPaused(false);
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopCraftLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [原地合成] 已停止。');
}

/** 背包（不含快捷欄以外的裝備格）沒有空格了。 */
function isInventoryFull(bot) {
    return bot.inventory.emptySlotCount() === 0;
}

/** 現在的材料能不能合成（背包 2×2，或身上有工作台時 3×3）。 */
function canCraft(bot, item) {
    const id = bot.registry.itemsByName[item].id;
    if (bot.recipesFor(id, null, 1, null).length > 0) return true;
    const hasTable = bot.inventory.items().some((it) => it.name === 'crafting_table');
    return hasTable && bot.recipesFor(id, null, 1, true).length > 0;
}

/** 這個物品的配方要用到哪些材料（名稱）。 */
function materialNames(bot, item) {
    if (typeof bot.recipesAll !== 'function') return [];
    const id = bot.registry.itemsByName[item].id;
    const names = new Set();
    for (const recipe of bot.recipesAll(id, null, true) || []) {
        for (const d of recipe.delta || []) {
            const info = bot.registry.items[d.id];
            if (d.count < 0 && info) names.add(info.name);
        }
    }
    return [...names];
}

/** 身上這個配方的材料共有幾個。 */
function materialCount(bot, item) {
    const names = materialNames(bot, item);
    return bot.inventory.items().filter((it) => names.includes(it.name)).reduce((sum, it) => sum + it.count, 0);
}

/** 側邊欄任務還差多少（例如「消耗 玄武岩 40 / 256」是 216）；讀不到回傳 null。 */
function taskRemaining(bot) {
    try {
        const info = readTask(bot);
        if (!info || info.progress == null || info.total == null) return null;
        return info.total - info.progress;
    } catch {
        return null;
    }
}

/** whenFull 時該不該出發去合成：能合成，而且背包滿了或材料已經夠任務用。 */
function readyWhenFull(bot, item, remaining = taskRemaining(bot)) {
    if (!canCraft(bot, item)) return false;
    if (isInventoryFull(bot)) return true;
    return remaining != null && remaining > 0 && materialCount(bot, item) >= remaining;
}

/** 背包內容的指紋：物品名稱與數量，用來看背包有沒有變。 */
function bagSignature(bot) {
    const counts = {};
    for (const it of bot.inventory.items()) counts[it.name] = (counts[it.name] || 0) + it.count;
    return Object.keys(counts).sort().map((name) => `${name}×${counts[name]}`).join(',');
}

/** 一行說明背包現況：空格、材料數、能不能合成、還在等什麼。 */
function describeBag(bot, item, whenFull) {
    try {
        const inv = bot.inventory;
        const empty = inv.emptySlotCount();
        // 背包 36 格是槽 inventoryStart～inventoryEnd-1（9～44），左手（槽 45）不算在裡面
        const emptySlots = [];
        if (Array.isArray(inv.slots) && inv.inventoryEnd) {
            for (let i = inv.inventoryStart; i < inv.inventoryEnd; i++) if (!inv.slots[i]) emptySlots.push(i);
        }
        const parts = [`空格 ${empty}${emptySlots.length ? `（槽 ${emptySlots.join('、')}）` : ''}`];
        const materials = materialNames(bot, item);
        for (const name of materials) {
            const count = inv.items().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
            parts.push(`${name} ${count} 個`);
        }
        const others = inv.items().filter((it) => !materials.includes(it.name)).map((it) => `${it.name}×${it.count}`);
        if (others.length) parts.push(`其他 ${others.join('、')}`);
        if (Array.isArray(inv.slots) && inv.slots.length > 45) {
            const offhand = inv.slots[45];
            parts.push(`左手 ${offhand ? `${offhand.name}×${offhand.count}` : '空'}`);
        }
        const remaining = taskRemaining(bot);
        if (remaining != null) parts.push(`任務還差 ${remaining}`);
        const craftable = canCraft(bot, item);
        parts.push(`能合成 ${craftable ? '是' : '否'}`);
        if (!craftable) parts.push('→ 材料不夠');
        else if (whenFull && !readyWhenFull(bot, item)) parts.push(`→ 還有 ${empty} 格空、材料也還不夠任務用，繼續撿`);
        else parts.push('→ 該去合成了');
        return parts.join('、');
    } catch (err) {
        return `讀不到背包（${errorMessage(err)}）`;
    }
}

/**
 * 一直合成到材料不夠（或停下）。回傳合成了幾份。
 * moveIfStuck：離開定點去合成時，工作台打不開就走到附近別的平地再試（原地等再久也一樣打不開）。
 */
async function craftUntilDone(bot, item, isActive, { moveIfStuck = false } = {}) {
    let total = 0;
    const openTable = moveIfStuck ? (b) => openTableMovingAround(b, { logLabel: '原地合成' }) : undefined;
    for (let round = 0; round < CRAFT_CONFIG.maxRoundsAway && isActive(); round++) {
        const crafted = await craftAll(bot, item, { logLabel: '原地合成', ...(openTable && { openTable }) });
        total += crafted;
        if (!crafted) break;
        const remaining = taskRemaining(bot);
        if (remaining != null && remaining <= 0) break; // 任務已經達標，剩下的材料留著
    }
    return total;
}

async function craftLoop(bot, { item, whenFull, away, back }, isActive) {
    let total = 0;
    let waiting = false;
    let lastReportAt = Date.now();
    let lastSyncAt = Date.now();
    let lastBag = bagSignature(bot);
    let lastBagChangeAt = Date.now();
    let fullSince = null;   // 背包滿了又不能合成，從什麼時候開始
    let nextTossAt = 0;
    while (isActive()) {
        let crafted = 0;
        const bag = bagSignature(bot);
        if (bag !== lastBag) {
            lastBag = bag;
            lastBagChangeAt = Date.now();
        }
        let ready = whenFull ? readyWhenFull(bot, item) : canCraft(bot, item);
        if (!ready && Date.now() - lastSyncAt >= CRAFT_CONFIG.syncEveryMs) {
            // BOT 以為的背包可能跟伺服器不一樣（漏收封包），定期對一次
            lastSyncAt = Date.now();
            const before = describeBag(bot, item, whenFull);
            await syncInventory(bot);
            const after = describeBag(bot, item, whenFull);
            if (before !== after) console.log(`🔄 [原地合成] 跟伺服器對過背包，跟 BOT 原本以為的不一樣：${before} ⇒ ${after}`);
            ready = whenFull ? readyWhenFull(bot, item) : canCraft(bot, item);
        }
        // 背包滿了又沒材料：什麼都撿不到，永遠等不到材料（實測卡 20 分鐘）。傳送去丟雜物（材料留著），丟完回定點
        const stuckFull = !ready && isInventoryFull(bot) && !canCraft(bot, item);
        fullSince = stuckFull ? fullSince ?? Date.now() : null;
        if (stuckFull && Date.now() - fullSince >= CRAFT_CONFIG.fullStuckMs && Date.now() >= nextTossAt) {
            console.log(`🎒 [原地合成] 背包滿了，材料卻不夠合成 ${item}，什麼都撿不到：${describeBag(bot, item, whenFull)}`);
            setStandPaused(true);
            let tossed = [];
            try {
                tossed = await tossJunkElsewhere(bot, Infinity, () => !isActive(), {
                    label: '原地合成', reason: '背包滿了又沒材料', keepNames: materialNames(bot, item)
                });
            } finally {
                setStandPaused(false);
            }
            if (tossed.length === 0) {
                nextTossAt = Date.now() + CRAFT_CONFIG.fullTossRetryMs;
                console.log(`⚠️ [原地合成] 沒有雜物可丟，${CRAFT_CONFIG.fullTossRetryMs / 60000} 分鐘後再看`);
            }
            fullSince = null;
            lastBagChangeAt = Date.now();
            continue;
        }
        if (!ready && whenFull && canCraft(bot, item) && Date.now() - lastBagChangeAt >= CRAFT_CONFIG.idleCraftMs) {
            console.log(`🎒 [原地合成] 背包 ${CRAFT_CONFIG.idleCraftMs / 60000} 分鐘沒變化（素材好像沒在進來），不等滿了先去合成：${describeBag(bot, item, whenFull)}`);
            ready = true;
        }
        if (ready && away) {
            // 離開出料口合成，合成完再回來；離開時定點站立不要踏回去
            console.log(`🎒 [原地合成] ${whenFull ? `${isInventoryFull(bot) ? '背包滿了' : '材料夠任務用了'}，` : ''}送 ${away} 離開去合成 ${item}`);
            setStandPaused(true);
            try {
                bot.chat(away);
                await sleep(CRAFT_CONFIG.teleportWaitMs);
                if (isActive()) crafted = await craftUntilDone(bot, item, isActive, { moveIfStuck: true });
            } finally {
                if (isActive()) {
                    console.log(`🔙 [原地合成] 合成了 ${crafted} 份，送 ${back} 回定點`);
                    bot.chat(back);
                    await sleep(CRAFT_CONFIG.teleportWaitMs);
                }
                setStandPaused(false);
            }
            if (!crafted && isActive()) {
                console.log(`⚠️ [原地合成] 離開去合成卻一份都沒合成，${CRAFT_CONFIG.awayFailCooldownMs / 1000} 秒後再試`);
                await sleep(CRAFT_CONFIG.awayFailCooldownMs);
            }
        } else if (ready) {
            crafted = await craftUntilDone(bot, item, isActive);
        }
        total += crafted;
        if (ready) lastBagChangeAt = Date.now();
        if (crafted > 0) {
            waiting = false;
        } else if (!waiting) {
            console.log(`⏳ [原地合成] ${whenFull ? '等背包撿滿或材料夠任務用' : '材料不夠'}再合成 ${item}...`);
            waiting = true;
        }
        if (Date.now() - lastReportAt >= CRAFT_CONFIG.reportEveryMs) {
            console.log(`📊 [原地合成] 已合成 ${total} 份 ${item}｜背包：${describeBag(bot, item, whenFull)}`);
            lastReportAt = Date.now();
        }
        await sleep(CRAFT_CONFIG.checkEveryMs);
    }
}

module.exports = { startCraftLoop, stopCraftLoop, isInventoryFull, canCraft, describeBag, readyWhenFull, CRAFT_CONFIG };
