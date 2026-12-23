// 跨模組共用的小工具：等待、逾時、停止 bot 動作、私訊主人。
const config = require('../../config');
const { MY_MASTER_ID } = config;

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

// BOT 主動私訊主人（失敗提醒、上線打招呼、卡住跳過…）的開關。預設關閉（config 寫 MASTER_NOTIFY: true 才預設開），
// 執行中私訊 notify 切換。關閉時訊息只印在小黑窗與記錄檔；回覆主人指令（replyMaster）不受影響。
let masterNotifyEnabled = config.MASTER_NOTIFY === true;

/** @param {boolean} enabled */
function setMasterNotify(enabled) {
    masterNotifyEnabled = Boolean(enabled);
}

function isMasterNotifyEnabled() {
    return masterNotifyEnabled;
}

// 一則聊天／指令的上限：原版 256 字；分流伺服器（BungeeCord）另外限制 768 bytes，中文一個字 3 bytes，
// 超過會直接被踢下線（實測：Cannot receive string longer than 768 (got 778 bytes)）。太長只送精簡版，全文印在小黑窗。
const CHAT_LIMIT = { chars: 240, bytes: 700 };
const BREAK_AFTER = new Set(['、', '，', '；', '。', '｜', '）', ' ', ',', ';']);
const MORE_TEXT = '…（詳見小黑窗）';

const fits = (text) => text.length <= CHAT_LIMIT.chars && Buffer.byteLength(text, 'utf8') <= CHAT_LIMIT.bytes;

/**
 * 訊息的精簡版：整則（含 prefix）放得進 CHAT_LIMIT 就原樣；太長就截短、盡量在標點後面斷，結尾加「…（詳見小黑窗）」。
 * 換行改成「｜」（一則聊天不能換行）。
 * @returns {{text: string, cut: boolean}} text 不含 prefix；cut 表示有截短
 */
function conciseChatText(text, prefix = '') {
    const flat = String(text).split('\n').map((line) => line.trim()).filter(Boolean).join('｜');
    if (fits(prefix + flat)) return { text: flat, cut: false };
    const chars = [...flat];
    let keep = 0;
    let lastBreak = 0;
    while (keep < chars.length && fits(prefix + chars.slice(0, keep + 1).join('') + MORE_TEXT)) {
        keep += 1;
        if (BREAK_AFTER.has(chars[keep - 1])) lastBreak = keep;
    }
    if (lastBreak > keep / 2) keep = lastBreak;
    return { text: chars.slice(0, keep).join('').trim() + MORE_TEXT, cut: true };
}

/** 私訊主人：只送一則精簡版，太長的話全文印在小黑窗。 */
function chatToMaster(bot, text) {
    // BOT 登入的就是主人帳號（例如控制台第二個 BOT 用本尊）：私訊自己會被當成主人指令，回覆又私訊自己，無限循環。
    // 這時只印在小黑窗（控制台也看得到）
    if (isMasterAccount(bot)) {
        console.log(`📝 [不私訊自己] ${text}`);
        return;
    }
    const prefix = `/m ${MY_MASTER_ID} `;
    const concise = conciseChatText(text, prefix);
    if (concise.cut) console.log(`📝 [私訊全文] ${text}`);
    bot.chat(prefix + concise.text);
}

/** BOT 登入的帳號就是主人本人。 */
function isMasterAccount(bot) {
    const name = bot && (bot.username || (bot.player && bot.player.username));
    return Boolean(name) && String(name).toLowerCase() === String(MY_MASTER_ID).toLowerCase();
}

/**
 * 共用檢查：BOT 送出的任何一則訊息（聊天、指令）太長就截成精簡版再送，全文印在小黑窗。
 * 分流伺服器收到超過 768 bytes 的字串會直接把 BOT 踢下線，這裡擋在最後一關。
 */
function installChatGuard(bot) {
    // 剛 createBot 時 mineflayer 的聊天功能還沒載入（bot.chat 不存在），等登入後再包
    if (typeof bot.chat !== 'function') {
        bot.once('login', () => installChatGuard(bot));
        return;
    }
    if (bot._chatGuarded) return;
    bot._chatGuarded = true;
    const send = bot.chat.bind(bot);
    bot.chat = (message) => {
        const text = String(message);
        if (fits(text)) return send(text);
        const concise = conciseChatText(text);
        console.log(`✂️ [送出訊息] 太長（${Buffer.byteLength(text, 'utf8')} bytes），只送精簡版；全文：${text}`);
        return send(concise.text);
    };
}

function notifyMaster(bot, text) {
    if (!masterNotifyEnabled) {
        console.log(`🔕 [私訊主人已關閉] ${text}`);
        return;
    }
    try {
        chatToMaster(bot, text);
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
    chatToMaster,
    isMasterAccount,
    conciseChatText,
    installChatGuard,
    CHAT_LIMIT,
    setMasterNotify,
    isMasterNotifyEnabled,
    toMinecraftAngles,
    fromMinecraftAngles
};
