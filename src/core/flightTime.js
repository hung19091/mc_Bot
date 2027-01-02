// 領地飛行時間：側邊欄「▲ 領地飛行 0 天 2,373/2,520秒」＝ 另外存的天數、今天剩下的秒數／每天的上限。
// 秒數會往下減，減到 0（而且沒有存的天數）伺服器就收回飛行權限。
const { readSidebar } = require('./scoreboard');

const FLIGHT_TIME_CONFIG = {
    emptySeconds: 0 // 剩下的秒數 ≤ 這個（而且 0 天）就算用完
};

const FLIGHT_PATTERN = /領地飛行\s*([\d,]+)\s*天\s*([\d,]+)\s*\/\s*([\d,]+)\s*秒/;
const toNumber = (text) => Number(String(text).replace(/,/g, ''));

/** 從側邊欄的文字讀出飛行時間；讀不到回傳 null。 */
function parseFlightTime(lines) {
    for (const line of lines || []) {
        const match = String(line).match(FLIGHT_PATTERN);
        if (match) return { days: toNumber(match[1]), seconds: toNumber(match[2]), max: toNumber(match[3]) };
    }
    return null;
}

/** BOT 目前的飛行時間（讀側邊欄）；側邊欄還沒出來或沒寫回傳 null。 */
function readFlightTime(bot) {
    const sidebar = readSidebar(bot);
    return sidebar ? parseFlightTime(sidebar.lines.map((line) => line.text)) : null;
}

/** 飛行時間用完了沒：true／false；讀不到側邊欄回傳 null。 */
function isFlightTimeEmpty(time) {
    if (!time) return null;
    return time.days === 0 && time.seconds <= FLIGHT_TIME_CONFIG.emptySeconds;
}

const describeFlightTime = (time) => (time ? `${time.days} 天 ${time.seconds.toLocaleString('en-US')}/${time.max.toLocaleString('en-US')} 秒` : '讀不到');

module.exports = { FLIGHT_TIME_CONFIG, parseFlightTime, readFlightTime, isFlightTimeEmpty, describeFlightTime };
