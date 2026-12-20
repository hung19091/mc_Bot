// 原地合成（{ craft: '物品' } 單獨一步）：站著不動，素材自己送上門（機器輸出、別人丟過來）會自動撿起，
// 材料夠就合成（背包 2×2，或身上有工作台時用隨身工作台 3×3），直到任務結束。給「合成物品時消耗 ○○」這類任務用。
// 跟 dig 的 craft 不一樣：這裡不挖、不走動；要定點請在前面用 stay（被推開會踏回來）。
//
// whenFull: true 等背包全滿才合成（一次合一大批）；away: '/back' 合成前先送這個指令離開出料口，
// 合成完再送一次回來（/back 來回）。去、回要用不同指令時加 back：
// away: '/warp HIRO_QQX_2', back: '/back' → 傳送回基地合成，合成完 /back 回到出料口。素材流得很快時，邊流進來邊合成會讓背包塞滿、熔爐沒地方放，合成一直失敗。
const config = require('../../config');
const { sleep, errorMessage } = require('../core/utils');
const { craftAll } = require('./harvest');
const { setStandPaused } = require('./stand');

const CRAFT_CONFIG = {
    checkEveryMs: 1000,
    reportEveryMs: 60000,
    teleportWaitMs: config.TELEPORT_WAIT_MS,
    maxRoundsAway: 20,      // 離開去合成時，最多連續合成幾輪（每輪最多 16 批）
    awayFailCooldownMs: 60000 // 離開去合成卻一份都沒合成，隔這麼久再試，免得一直 /back 來回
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
    console.log(`🔨 [原地合成] 站在原地等素材，${whenFull ? '背包滿了' : '夠了'}就${away ? `送 ${away} 離開去` : ''}合成 ${item}`);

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

/** 一直合成到材料不夠（或停下）。回傳合成了幾份。 */
async function craftUntilDone(bot, item, isActive) {
    let total = 0;
    for (let round = 0; round < CRAFT_CONFIG.maxRoundsAway && isActive(); round++) {
        const crafted = await craftAll(bot, item, { logLabel: '原地合成' });
        total += crafted;
        if (!crafted) break;
    }
    return total;
}

async function craftLoop(bot, { item, whenFull, away, back }, isActive) {
    let total = 0;
    let waiting = false;
    let lastReportAt = Date.now();
    while (isActive()) {
        let crafted = 0;
        const ready = whenFull ? isInventoryFull(bot) && canCraft(bot, item) : canCraft(bot, item);
        if (ready && away) {
            // 離開出料口合成，合成完再回來；離開時定點站立不要踏回去
            console.log(`🎒 [原地合成] ${whenFull ? '背包滿了，' : ''}送 ${away} 離開去合成 ${item}`);
            setStandPaused(true);
            try {
                bot.chat(away);
                await sleep(CRAFT_CONFIG.teleportWaitMs);
                if (isActive()) crafted = await craftUntilDone(bot, item, isActive);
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
        if (crafted > 0) {
            waiting = false;
        } else if (!waiting) {
            console.log(`⏳ [原地合成] ${whenFull ? '等背包撿滿' : '材料不夠'}再合成 ${item}...`);
            waiting = true;
        }
        if (Date.now() - lastReportAt >= CRAFT_CONFIG.reportEveryMs) {
            console.log(`📊 [原地合成] 已合成 ${total} 份 ${item}`);
            lastReportAt = Date.now();
        }
        await sleep(CRAFT_CONFIG.checkEveryMs);
    }
}

module.exports = { startCraftLoop, stopCraftLoop, isInventoryFull, canCraft, CRAFT_CONFIG };
