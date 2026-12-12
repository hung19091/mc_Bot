// 跨模組共用的小工具：等待、逾時、停止 bot 動作、私訊主人。
const { MY_MASTER_ID } = require('./config');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 為 promise 加上逾時；逾時會以指定名稱 reject，但不會取消原本的動作，
 * 呼叫端需自行用 haltBot() 收尾。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} name
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, name) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`${name} after ${ms}ms`);
            err.name = name;
            reject(err);
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 立即停止尋路、挖掘與按鍵狀態。
 * 注意：不要用 pathfinder.stop()，它只設旗標，會讓下一次 goto() 直接失敗。
 * @param {import('mineflayer').Bot} bot
 */
function haltBot(bot) {
    if (!bot) {
        return;
    }
    try { bot.pathfinder && bot.pathfinder.setGoal(null); } catch (e) { }
    try { typeof bot.stopDigging === 'function' && bot.stopDigging(); } catch (e) { }
    try { typeof bot.clearControlStates === 'function' && bot.clearControlStates(); } catch (e) { }
}

/**
 * 反覆檢查條件，直到成立、逾時或被取消。
 * @param {() => boolean} check
 * @param {number} timeoutMs
 * @param {() => boolean} [isCancelled]
 * @param {number} [intervalMs=100]
 * @returns {Promise<boolean>} 條件是否在時限內成立
 */
async function waitForCondition(check, timeoutMs, isCancelled = () => false, intervalMs = 100) {
    const deadline = Date.now() + timeoutMs;
    while (!isCancelled()) {
        if (check()) {
            return true;
        }
        if (Date.now() >= deadline) {
            return false;
        }
        await sleep(intervalMs);
    }
    return false;
}

function errorMessage(err) {
    return err && err.message ? err.message : String(err);
}

function notifyMaster(bot, text) {
    try {
        bot.chat(`/m ${MY_MASTER_ID} ${text}`);
    } catch (e) { }
}

module.exports = { sleep, withTimeout, waitForCondition, haltBot, errorMessage, notifyMaster };
