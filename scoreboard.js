// 讀取右側計分板（sidebar）。mineflayer 的 sidebar.items 已依分數由大到小排序，
// 也就是畫面上由上到下的順序；displayName 會把 team 前後綴組回完整的一行。

const FORMATTING_CODE_PATTERN = /§[0-9a-fk-or]/gi;

/**
 * @param {import('mineflayer').Bot} bot
 * @returns {{title: string, lines: {score: number, text: string}[]}|null} 沒有 sidebar 時回傳 null
 */
function readSidebar(bot) {
    const sidebar = bot.scoreboard && bot.scoreboard.sidebar;
    if (!sidebar) return null;

    const lines = sidebar.items.map(item => ({
        score: item.value,
        text: String(item.displayName).replace(FORMATTING_CODE_PATTERN, '').trim()
    }));
    const title = String(sidebar.title ?? '').replace(FORMATTING_CODE_PATTERN, '').trim();
    return { title, lines };
}

module.exports = { readSidebar };
