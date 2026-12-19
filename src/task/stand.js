// 定點站立：站在指定的格子、面向指定方向，什麼都不做，直到任務系統叫停。
// 適合「人站在旁邊，機器自己跑」的任務（例如自動農場要有玩家在附近才會運作）。
// 被推開就踏回去，並轉回原本的方向。
const { sleep, errorMessage, haltBot } = require('../core/utils');
const { stepOnto, isOnBlock, face } = require('./movement');

const STAND_CONFIG = {
    checkEveryMs: 1000,
    reportEveryMs: 60000
};

let generation = 0;
let running = false;
let paused = false; // 暫時離開定點（例如原地合成 /back 去別處合成）時不要踏回去

/** 暫停／恢復「被推開就踏回去」。離開定點前暫停，回來後恢復。 */
function setStandPaused(value) {
    paused = value;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{standAt: number[], faceTo?: number[]|null}} options standAt：站立格；faceTo：F3 的 [左右, 上下]
 * @returns {boolean}
 */
function startStandLoop(bot, { standAt, faceTo = null }) {
    stopStandLoop();
    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    console.log(`🧍 [定點站立] 站在 (${standAt.join(', ')}) 等任務完成`);

    standLoop(bot, { standAt, faceTo }, isActive)
        .catch((err) => console.error('❌ [定點站立] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopStandLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [定點站立] 已停止。');
}

async function standLoop(bot, { standAt, faceTo }, isActive) {
    let offReported = false;
    let lastReportAt = Date.now();
    bot.clearControlStates();

    while (isActive()) {
        if (Date.now() - lastReportAt >= STAND_CONFIG.reportEveryMs) {
            console.log(`🧍 [定點站立] 還站在 (${standAt.join(', ')})`);
            lastReportAt = Date.now();
        }

        if (paused) {
            offReported = false;
        } else if (!isOnBlock(bot, ...standAt)) {
            if (!offReported) {
                const { x, y, z } = bot.entity.position;
                console.log(`⚠️ [定點站立] 離開定點，目前在 (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})，踏回去`);
                offReported = true;
            }
            haltBot(bot);
            if (await stepOnto(bot, standAt, isActive) && faceTo && isActive()) await face(bot, faceTo);
        } else {
            offReported = false;
        }
        await sleep(STAND_CONFIG.checkEveryMs);
    }
}

module.exports = { startStandLoop, stopStandLoop, setStandPaused, STAND_CONFIG };
