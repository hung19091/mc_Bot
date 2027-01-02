// 領地安全模式（關閉生怪）：/csafe 是開關切換，送之前不知道現在是開還是關，
// 所以送出後讀伺服器回覆：回「已關閉」代表剛剛把它關掉了，再送一次把它打開。
// 每次看得懂的回覆都是「現在的狀態」，所以沒看到「已開啟」就隔一下再切一次、再讀，最多 maxToggles 次。
// （1/2 16:06 第二次 /csafe 4 秒內只收到上一次回覆的尾巴「套用範圍：整塊領地…」，BOT 放棄，安全模式留在關閉）
const config = require('../../config');
const { waitForCondition, sleep } = require('../core/utils');

const SAFE_TIMING = {
    maxToggles: 4,   // 最多送幾次 /csafe（看到已開啟就停）
    gapMs: 1500      // 兩次之間等多久（上一次的回覆晚到、伺服器有冷卻）
};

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
    const others = []; // 不是 system 的訊息（快捷欄上方的字之類），只記 LOG 查問題
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (!text || text.includes(' -> ')) return;
        if (position === 'system') lines.push(text);
        else others.push(`${position}：${text}`);
    };
    bot.on('messagestr', onMessage);
    try {
        bot.chat(settings().cmd);
        await waitForCondition(() => readSafeModeReply(lines) !== null, settings().replyWaitMs, () => !isActive());
    } finally {
        bot.removeListener('messagestr', onMessage);
    }
    const result = readSafeModeReply(lines);
    const otherText = result === null && others.length > 0 ? `；其他訊息：${others.join(' ｜ ')}` : '';
    console.log(`🛡️ [建築] ${settings().cmd} → ${result === 'on' ? '已開啟' : result === 'off' ? '已關閉' : `看不出來（${settings().replyWaitMs / 1000} 秒內的回覆：${lines.join(' ｜ ') || '沒有'}${otherText}）`}`);
    return result;
}

/**
 * 確保領地安全模式是開的（不生怪）。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function ensureSafeMode(bot, isActive) {
    let last = null; // 最後一次看得懂的狀態
    let sent = 0;
    for (let i = 0; i < SAFE_TIMING.maxToggles && isActive(); i++) {
        if (i > 0) await sleep(SAFE_TIMING.gapMs);
        if (!isActive()) break;
        const state = await toggleOnce(bot, isActive);
        sent += 1;
        if (state === 'on') return { ok: true };
        if (state) last = state;
        // 已關閉（剛剛被切掉）或看不出來（回覆沒收到，可能切了也可能沒切）：再切一次，看下一次的回覆
    }
    if (!isActive()) return { ok: false, reason: '已停止' };
    const cmd = settings().cmd;
    const reason = last === 'off'
        ? `送了 ${sent} 次 ${cmd}，最後一次看得懂的是「已關閉」，安全模式可能是關的，請手動 ${cmd} 確認`
        : `送了 ${sent} 次 ${cmd} 都沒有看得懂的回覆，安全模式可能被切成關的，請手動 ${cmd} 確認`;
    console.log(`🛡️❌ [建築] ${reason}`);
    return { ok: false, reason };
}

module.exports = { ensureSafeMode, readSafeModeReply, SAFE_TIMING };
