// 跨模組共用的小工具：等待、逾時、停止 bot 動作、私訊主人。
const { MY_MASTER_ID } = require('../../config');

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

// 角度換算：遊戲 F3 的 Facing（度）與 mineflayer 的 yaw/pitch（弧度）。
// F3：yaw 0 = 南、90 = 西、±180 = 北，pitch 正值往下看；
// mineflayer：yaw 0 = 北、逆時針增加，pitch 正值往上看（同 mineflayer/lib/conversions）。
const toDegrees = (rad) => rad * 180 / Math.PI;
const toRadians = (deg) => deg * Math.PI / 180;
const round1 = (value) => Math.round(value * 10) / 10 || 0;

/**
 * @param {number} yaw mineflayer yaw（弧度）
 * @param {number} pitch mineflayer pitch（弧度）
 * @returns {{yaw: number, pitch: number}} F3 的角度，yaw 介於 -180 ~ 180
 */
function toMinecraftAngles(yaw, pitch) {
    const mcYaw = ((180 - toDegrees(yaw)) % 360 + 540) % 360 - 180;
    return { yaw: round1(mcYaw), pitch: round1(-toDegrees(pitch)) };
}

/**
 * @param {number} yawDeg F3 的左右角度
 * @param {number} pitchDeg F3 的上下角度
 * @returns {{yaw: number, pitch: number}} mineflayer 用的弧度
 */
function fromMinecraftAngles(yawDeg, pitchDeg) {
    return { yaw: toRadians(180 - yawDeg), pitch: toRadians(-pitchDeg) };
}

module.exports = {
    sleep,
    withTimeout,
    waitForCondition,
    haltBot,
    errorMessage,
    notifyMaster,
    toMinecraftAngles,
    fromMinecraftAngles
};
