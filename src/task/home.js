// 傳送回家（或回基地）並確認真的到了：送出指令後等伺服器說「已抵達」，或 BOT 確實被傳到遠處。
// 沒等到就重送，送滿次數還是沒到就私訊主人，附上伺服器這段時間的回覆（例如冷卻中、傳送點不存在）。
// 以前只送指令等固定秒數，傳送沒成功也不知道，BOT 停在原地接不到任務（見 accept.js 的 recoverFloor）。
const config = require('../../config');
const { sleep } = require('../core/utils');
const { positionText } = require('./shared');

const HOME_CONFIG = {
    attempts: 3,            // 最多送幾次指令
    arriveWaitMs: 20000,    // 每次送出後最多等多久（廢土的傳送常要 10 秒左右）
    settleMs: 2000,         // 到了之後再等一下讓區塊載入
    movedDistance: 8,       // 被拉到這麼遠以外也算到了
    // /warp 回「已抵達 公共傳送點…」，/homes 回「傳送到 storage。」（本來就在那裡時也沒移動，只能靠這句）
    arrivedPattern: /已抵達|^傳送到/
};

/**
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 * @param {{command?: string, label?: string, notify?: (text: string) => void, timing?: object}} [options]
 *   command：傳送指令（預設 TASK_HOME_COMMAND）；label：印在小黑窗的動作名稱；
 *   notify：最後還是沒到時怎麼通知主人（預設只印在小黑窗）；timing：測試用，覆蓋 HOME_CONFIG
 * @returns {Promise<boolean>} 有沒有確認到達
 */
async function warpHome(bot, isActive, { command = config.TASK_HOME_COMMAND, label = '回家待命', notify, timing = {} } = {}) {
    const settings = { ...HOME_CONFIG, ...timing };
    if (!command) return false;
    const replies = [];

    for (let attempt = 1; attempt <= settings.attempts && isActive(); attempt++) {
        console.log(`🏠 [任務] ${label}：${command}${attempt > 1 ? `（第 ${attempt} 次）` : ''}`);
        const result = await sendAndWait(bot, command, settings, isActive, replies);
        if (!isActive()) return false;
        if (result) {
            console.log(`✅ [任務] ${label}：已到達 ${positionText(bot)}（${result}）`);
            await sleep(settings.settleMs);
            return true;
        }
        console.log(`⚠️ [任務] ${label}：送出 ${command} 等了 ${settings.arriveWaitMs / 1000} 秒沒到達，還在 ${positionText(bot)}`);
    }
    if (!isActive()) return false;

    const heard = replies.slice(-3).map((text) => text.slice(0, 60)).join(' ｜ ');
    const text = `${label}失敗：送了 ${settings.attempts} 次 ${command} 都沒收到「已抵達」，BOT 還在 ${positionText(bot)}。`
        + `伺服器回覆：${heard || '沒有'}`;
    console.log(`📨 [任務] ${text}`);
    if (notify) notify(text);
    return false;
}

/**
 * 送一次指令，等到「已抵達」或被傳到遠處。
 * @returns {Promise<string|null>} 到達的依據；沒到回傳 null
 */
async function sendAndWait(bot, command, settings, isActive, replies) {
    const start = bot.entity.position.clone();
    let arrived = null;
    const onMessage = (message, position) => {
        const text = String(message).trim();
        // 只看系統訊息，排除私訊（含 ->）和玩家聊天
        if (!text || (position && position !== 'system') || text.includes(' -> ')) return;
        replies.push(text);
        if (settings.arrivedPattern.test(text)) arrived = `收到「${text.slice(0, 20)}」`;
    };
    const onForcedMove = () => {
        if (bot.entity.position.distanceTo(start) >= settings.movedDistance) arrived = arrived || '被傳送到別處';
    };
    bot.on('messagestr', onMessage);
    bot.on('forcedMove', onForcedMove);
    try {
        bot.chat(command);
        const since = Date.now();
        while (!arrived && isActive() && Date.now() - since < settings.arriveWaitMs) {
            await sleep(Math.min(100, settings.arriveWaitMs));
        }
    } finally {
        bot.removeListener('messagestr', onMessage);
        bot.removeListener('forcedMove', onForcedMove);
    }
    return arrived;
}

module.exports = { warpHome, HOME_CONFIG };
