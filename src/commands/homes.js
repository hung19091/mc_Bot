// sethome 指令：在 BOT 目前的位置設定 home，把名稱與伺服器的回覆私訊給主人，之後可以當任務傳送點。
// 常見用法：主人 /tpahere 把 BOT 叫到任務點 → 私訊 sethome → 把回傳的 cmd 貼進 tasks.js。
const config = require('../../config');
const { sleep } = require('../core/utils');

const HOME_CONFIG = {
    replyWaitMs: 3000,  // 送出 /sethome 後收集伺服器回覆的時間
    maxReplyLines: 2
};

// 大多數伺服器的 home 名稱只接受英數與底線
const HOME_NAME_PATTERN = /^[A-Za-z0-9_]{1,16}$/;

/** 沒指定名稱時自動取名：t + 月日時分，例如 12月15日 14:30 → t12151430。 */
function makeHomeName(date = new Date()) {
    const pad = (value) => String(value).padStart(2, '0');
    return `t${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function isValidHomeName(name) {
    return HOME_NAME_PATTERN.test(name);
}

/**
 * 送出 /sethome，等幾秒收集伺服器回覆，再私訊主人結果。
 * @param {import('mineflayer').Bot} bot
 * @param {string} requestedName 主人指定的名稱，空字串代表自動取名
 * @param {(text: string) => void} reply 私訊主人
 */
async function setHome(bot, requestedName, reply) {
    const name = requestedName || makeHomeName();
    if (!isValidHomeName(name)) {
        reply(`home 名稱只能用英文、數字、底線（最多 16 字）：${name}`);
        return;
    }

    const replies = [];
    // 只收系統訊息，排除私訊（含 ->）；玩家聊天在 chat 位置，不會混進來
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (position === 'system' && text && !text.includes(' -> ')) replies.push(text);
    };
    bot.on('messagestr', onMessage);
    const { x, y, z } = bot.entity.position.floored();
    const command = `${config.SET_HOME_COMMAND} ${name}`;
    console.log(`🏠 [sethome] 在 (${x}, ${y}, ${z}) 送出：${command}`);
    try {
        bot.chat(command);
        await sleep(HOME_CONFIG.replyWaitMs);
    } finally {
        bot.removeListener('messagestr', onMessage);
    }

    const shown = replies.slice(0, HOME_CONFIG.maxReplyLines).map((text) => text.slice(0, 60)).join(' ｜ ');
    const snippet = `{ cmd: '${config.HOME_COMMAND} ${name}', wait: 5 },`;
    console.log(`🏠 [sethome] 伺服器回覆：${replies.join(' ｜ ') || '（沒有）'}`);
    console.log(`🏠 [sethome] 可以直接貼進 tasks.js 的 steps：\n    ${snippet}`);
    reply(`已送出 ${command}（位置 ${x}, ${y}, ${z}）。伺服器：${shown || '沒有回覆'}。任務傳送點：${config.HOME_COMMAND} ${name}`);
}

module.exports = { setHome, makeHomeName, isValidHomeName, HOME_CONFIG };
