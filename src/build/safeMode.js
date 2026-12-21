// 領地安全模式（關閉生怪）：/csafe 是開關切換，送之前不知道現在是開還是關，
// 所以送出後讀伺服器回覆：回「已關閉」代表剛剛把它關掉了，再送一次把它打開。
const config = require('../../config');
const { waitForCondition } = require('../core/utils');

function settings() {
    return config.BUILD.SAFE_MODE;
}

/**
 * 從伺服器回覆判斷安全模式現在是開還是關。
 * @param {string[]} lines
 * @returns {'on'|'off'|null} 看不出來回傳 null
 */
function readSafeModeReply(lines) {
    const { keyword, onText, offText } = settings();
    for (const line of lines) {
        if (!line.includes(keyword)) continue;
        if (line.includes(offText)) return 'off';
        if (line.includes(onText)) return 'on';
    }
    return null;
}

/** 送一次 /csafe，收集回覆，回傳現在是開還是關。 */
async function toggleOnce(bot, isActive) {
    const lines = [];
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (position === 'system' && text && !text.includes(' -> ')) lines.push(text);
    };
    bot.on('messagestr', onMessage);
    try {
        bot.chat(settings().cmd);
        await waitForCondition(() => readSafeModeReply(lines) !== null, settings().replyWaitMs, () => !isActive());
    } finally {
        bot.removeListener('messagestr', onMessage);
    }
    const result = readSafeModeReply(lines);
    console.log(`🛡️ [建築] ${settings().cmd} → ${result === 'on' ? '已開啟' : result === 'off' ? '已關閉' : `看不出來（回覆：${lines.join(' ｜ ') || '沒有'}）`}`);
    return result;
}

/**
 * 確保領地安全模式是開的（不生怪）。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function ensureSafeMode(bot, isActive) {
    let state = await toggleOnce(bot, isActive);
    if (state === 'off' && isActive()) state = await toggleOnce(bot, isActive); // 剛剛被我們關掉了，再切回開
    if (state === 'on') return { ok: true };
    if (!isActive()) return { ok: false, reason: '已停止' };
    return { ok: false, reason: state === 'off' ? `送了兩次 ${settings().cmd} 還是「已關閉」` : `${settings().cmd} 沒有看得懂的回覆` };
}

module.exports = { ensureSafeMode, readSafeModeReply };
