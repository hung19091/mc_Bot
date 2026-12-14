// 定點釣魚：站在釣魚點、面向水面，拿釣竿一直拋竿、收竿，直到任務系統叫停。
// 魚上鉤的判斷交給 mineflayer 的 bot.fish()（看浮標旁邊的水花粒子）。
// 拋出去太久沒反應（浮標卡在方塊上、沒落進水裡）就收竿重拋。
const { sleep, errorMessage, haltBot, notifyMaster } = require('../core/utils');
const { stepOnto, isOnBlock } = require('./movement');

const FISHING_CONFIG = {
    castTimeoutMs: 60000,   // 原版魚上鉤最慢約 30 秒，超過這麼久沒反應就收竿重拋
    betweenCastsMs: 800,    // 收竿後等一下再拋，讓戰利品飛回來
    waitMs: 2000,           // 沒釣竿時，隔多久再看
    reportEveryMs: 60000
};

const FISHING_ROD = 'fishing_rod';

let generation = 0;
let running = false;
let currentBot = null;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{standAt?: number[]|null}} [options] standAt：釣魚點（上一個 goto），被擠開時走回去
 * @returns {boolean}
 */
function startFishingLoop(bot, { standAt = null } = {}) {
    stopFishingLoop();
    const myGeneration = ++generation;
    running = true;
    currentBot = bot;
    const isActive = () => running && generation === myGeneration;
    console.log('🎣 [釣魚] 開始釣魚');

    fishingLoop(bot, { standAt }, isActive)
        .catch((err) => console.error('❌ [釣魚] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopFishingLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    reelIn(currentBot);
    currentBot = null;
    console.log('🛑 [釣魚] 已停止。');
}

/** 浮標還在水裡就收竿（手上要是釣竿才會收，不會誤用別的東西）。 */
function reelIn(bot) {
    if (!bot || !bot.heldItem || bot.heldItem.name !== FISHING_ROD) return;
    if (!Object.values(bot.entities).some((entity) => entity && entity.name === 'fishing_bobber')) return;
    try {
        bot.activateItem();
    } catch {
        // 斷線中之類的情況，不需要處理
    }
}

async function fishingLoop(bot, { standAt }, isActive) {
    let caught = 0;
    let lastReportAt = Date.now();
    let waitingFor = '';
    let noRodNotified = false;

    const wait = async (reason) => {
        if (waitingFor !== reason) console.log(`⏳ [釣魚] ${reason}`);
        waitingFor = reason;
        await sleep(FISHING_CONFIG.waitMs);
    };

    while (isActive()) {
        if (Date.now() - lastReportAt >= FISHING_CONFIG.reportEveryMs) {
            console.log(`📊 [釣魚] 已釣起 ${caught} 次`);
            lastReportAt = Date.now();
        }

        if (standAt && !isOnBlock(bot, ...standAt)) {
            haltBot(bot);
            if (!(await stepOnto(bot, standAt, isActive))) await wait('離釣魚點太遠或被擋住，等待回到附近...');
            continue;
        }

        const rod = bot.inventory.items().find((item) => item.name === FISHING_ROD);
        if (!rod) {
            if (!noRodNotified) {
                notifyMaster(bot, '🎣 釣竿用完了（或身上沒有釣竿），釣魚任務暫停，請補釣竿給 BOT。');
                noRodNotified = true;
            }
            await wait('身上沒有釣竿，等待補給...');
            continue;
        }
        noRodNotified = false;
        waitingFor = '';

        try {
            bot.clearControlStates();
            if (!bot.heldItem || bot.heldItem.name !== FISHING_ROD) await bot.equip(rod, 'hand');
            if (!isActive()) return;
            if (await castOnce(bot, isActive)) caught += 1;
        } catch (err) {
            if (!isActive()) return;
            console.log(`⚠️ [釣魚] 這一竿沒釣到：${errorMessage(err)}`);
        }
        await sleep(FISHING_CONFIG.betweenCastsMs);
    }
}

/**
 * 拋一竿，等魚上鉤自動收竿。逾時就收竿。
 * @returns {Promise<boolean>} 有釣起東西回傳 true
 */
async function castOnce(bot, isActive) {
    let timer = null;
    const fishing = bot.fish().then(() => true);
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), FISHING_CONFIG.castTimeoutMs);
    });
    try {
        const result = await Promise.race([fishing, timeout]);
        if (result === 'timeout') {
            fishing.catch(() => {}); // 收竿會讓 bot.fish() 以「Fishing cancelled」結束
            if (isActive()) {
                console.log('⚠️ [釣魚] 拋出去太久沒動靜，收竿重拋（浮標可能沒落進水裡，檢查 face 角度）');
                reelIn(bot);
            }
            return false;
        }
        return true;
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { startFishingLoop, stopFishingLoop, castOnce, FISHING_CONFIG };
