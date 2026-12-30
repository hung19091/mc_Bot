// 定點站立：站在指定的格子、面向指定方向，什麼都不做，直到任務系統叫停。
// 適合「人站在旁邊，機器自己跑」的任務（例如自動農場要有玩家在附近才會運作）。
// 被推開就踏回去，並轉回原本的方向；離太遠（例如被伺服器拉回幾十格外）就重新走過去，
// 走了幾次還是站不住（12/30 實測：走到定點 5 秒後被伺服器拉回 24 格外的 warp 點，之後 20 分鐘原地不動）
// 就發出「做不下去」，任務模式馬上寫卡住記錄、跳過，不用等 20 分鐘。
const { sleep, errorMessage, haltBot } = require('../core/utils');
const { stepOnto, isOnBlock, face, goToBlock } = require('./movement');
const { GIVE_UP_EVENT } = require('./craftCycle');

const STAND_CONFIG = {
    checkEveryMs: 1000,
    reportEveryMs: 60000,
    walkBackTries: 3,        // 離太遠踏不回去時，重新走過去最多幾次；都站不住就放棄
    walkBackWaitMs: 5000     // 走回去之後隔這麼久再看（伺服器拉回常常晚幾秒）
};

// 測試換得掉
const deps = { goToBlock: (...args) => goToBlock(...args) };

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

const posText = (pos) => `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`;

async function standLoop(bot, { standAt, faceTo }, isActive) {
    let offReported = false;
    let lastReportAt = Date.now();
    let walkBacks = 0;
    let pulls = 0;
    let onSince = 0;
    const onForced = () => { pulls++; };
    if (typeof bot.on === 'function') bot.on('forcedMove', onForced);
    bot.clearControlStates();
    try {
        await standWhile();
    } finally {
        if (typeof bot.removeListener === 'function') bot.removeListener('forcedMove', onForced);
    }

    async function standWhile() {
        while (isActive()) {
            if (Date.now() - lastReportAt >= STAND_CONFIG.reportEveryMs) {
                const here = isOnBlock(bot, ...standAt);
                console.log(here ? `🧍 [定點站立] 還站在 (${standAt.join(', ')})` : `⚠️ [定點站立] 不在定點 (${standAt.join(', ')})，目前在 ${posText(bot.entity.position)}`);
                lastReportAt = Date.now();
            }

            if (!isOnBlock(bot, ...standAt)) onSince = 0;
            if (paused) {
                offReported = false;
            } else if (!isOnBlock(bot, ...standAt)) {
                if (!offReported) {
                    const { x, y, z } = bot.entity.position;
                    console.log(`⚠️ [定點站立] 離開定點，目前在 (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})，踏回去`);
                    offReported = true;
                }
                haltBot(bot);
                if (await stepOnto(bot, standAt, isActive)) {
                    if (faceTo && isActive()) await face(bot, faceTo);
                } else if (isActive()) {
                    // 離太遠踏不回去：重新走過去；走了幾次還是站不住就放棄
                    if (walkBacks >= STAND_CONFIG.walkBackTries) {
                        const reason = `站不到定點 (${standAt.join(', ')})：走過去 ${walkBacks} 次都站不住，現在在 ${posText(bot.entity.position)}`
                            + `${pulls > 0 ? `，被伺服器拉回 ${pulls} 次（可能是領地不讓進、或那邊有東西擋）` : ''}`;
                        console.log(`❌ [定點站立] ${reason}`);
                        bot.emit(GIVE_UP_EVENT, { reason });
                        return;
                    }
                    walkBacks++;
                    console.log(`🚶 [定點站立] 離定點太遠，重新走過去（第 ${walkBacks} 次）`);
                    try {
                        await deps.goToBlock(bot, standAt, isActive);
                        if (faceTo && isActive() && isOnBlock(bot, ...standAt)) await face(bot, faceTo);
                    } catch (err) {
                        console.log(`⚠️ [定點站立] 走回定點失敗：${errorMessage(err)}`);
                    }
                    offReported = false;
                    await sleep(STAND_CONFIG.walkBackWaitMs);
                }
            } else {
                offReported = false;
                // 站穩一段時間了：之前的走回去、拉回次數歸零（偶爾被怪撞遠不會累積到放棄）
                if (!onSince) onSince = Date.now();
                else if (Date.now() - onSince >= STAND_CONFIG.reportEveryMs) { walkBacks = 0; pulls = 0; }
            }
            await sleep(STAND_CONFIG.checkEveryMs);
        }
    }
}

module.exports = { startStandLoop, stopStandLoop, setStandPaused, STAND_CONFIG, deps };
