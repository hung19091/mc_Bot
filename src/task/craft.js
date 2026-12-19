// 原地合成（{ craft: '物品' } 單獨一步）：站著不動，素材自己送上門（機器輸出、別人丟過來）會自動撿起，
// 材料夠就用背包 2×2 合成，直到任務結束。給「合成物品時消耗 ○○」這類任務用。
// 跟 dig 的 craft 不一樣：這裡不挖、不走動；要定點請在前面用 stay（被推開會踏回來）。
const { sleep, errorMessage } = require('../core/utils');
const { craftAll } = require('./harvest');

const CRAFT_CONFIG = {
    checkEveryMs: 1000,
    reportEveryMs: 60000
};

let generation = 0;
let running = false;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{item: string}} options 要合成的物品（例如 polished_basalt）
 * @returns {boolean}
 */
function startCraftLoop(bot, { item }) {
    stopCraftLoop();
    if (!bot.registry.itemsByName[item]) {
        console.log(`❌ [原地合成] 物品名稱有誤：${item}`);
        return false;
    }
    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`🔨 [原地合成] 站在原地等素材，夠了就合成 ${item}`);

    craftLoop(bot, item, isActive)
        .catch((err) => console.error('❌ [原地合成] 意外結束：', errorMessage(err)))
        .finally(() => {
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

async function craftLoop(bot, item, isActive) {
    let total = 0;
    let waiting = false;
    let lastReportAt = Date.now();
    while (isActive()) {
        const crafted = await craftAll(bot, item, { logLabel: '原地合成' });
        total += crafted;
        if (crafted > 0) {
            waiting = false;
        } else if (!waiting) {
            console.log(`⏳ [原地合成] 材料不夠合成 ${item}，等素材送過來...`);
            waiting = true;
        }
        if (Date.now() - lastReportAt >= CRAFT_CONFIG.reportEveryMs) {
            console.log(`📊 [原地合成] 已合成 ${total} 份 ${item}`);
            lastReportAt = Date.now();
        }
        await sleep(CRAFT_CONFIG.checkEveryMs);
    }
}

module.exports = { startCraftLoop, stopCraftLoop, CRAFT_CONFIG };
