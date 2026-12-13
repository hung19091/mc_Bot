// 讀取右側計分板（sidebar）。
// mineflayer 4.37 在 1.20.3 以後收不到分數：新版 scoreboard_score 封包沒有 action 欄位，
// 它只在 action === 0 時加入，所以 sidebar.items 永遠是空的；標題也變成 NBT 物件。
// 這裡自己監聽封包記錄分數，排序後組出畫面上由上到下的每一行。

const FORMATTING_CODE_PATTERN = /§[0-9a-fk-or]/gi;

/** @type {WeakMap<object, {ChatMessage: any, objectives: Map<string, Map<string, {name: string, value: number, displayName: any}>>}>} */
const trackers = new WeakMap();

/**
 * 在登入前安裝，才收得到進服時送來的整份計分板。每個 bot 只裝一次。
 * @param {import('mineflayer').Bot} bot
 */
function installSidebarTracker(bot) {
    if (trackers.has(bot)) return;

    const tracker = { ChatMessage: null, objectives: new Map() };
    trackers.set(bot, tracker);
    const client = bot._client;

    const getChatMessage = () => {
        if (!tracker.ChatMessage) tracker.ChatMessage = require('prismarine-chat')(bot.registry);
        return tracker.ChatMessage;
    };

    client.on('scoreboard_objective', (packet) => {
        if (packet.action === 1) tracker.objectives.delete(packet.name);
    });

    client.on('scoreboard_score', (packet) => {
        // 舊版：action 0 新增/更新、1 移除；1.20.3+：沒有 action，一律是新增/更新
        if (packet.action === 1) {
            removeEntry(tracker, packet.itemName, packet.scoreName);
            return;
        }
        if (packet.action !== undefined && packet.action !== 0) return;

        let entries = tracker.objectives.get(packet.scoreName);
        if (!entries) {
            entries = new Map();
            tracker.objectives.set(packet.scoreName, entries);
        }
        entries.set(packet.itemName, {
            name: packet.itemName,
            value: packet.value,
            displayName: packet.display_name ? getChatMessage().fromNotch(packet.display_name) : null
        });
    });

    // 1.20.3+ 移除分數改用獨立的 reset_score 封包
    client.on('reset_score', (packet) => {
        removeEntry(tracker, packet.entity_name, packet.objective_name);
    });
}

function removeEntry(tracker, entityName, objectiveName) {
    if (objectiveName) {
        tracker.objectives.get(objectiveName)?.delete(entityName);
        return;
    }
    for (const entries of tracker.objectives.values()) {
        entries.delete(entityName);
    }
}

function toPlainText(value, ChatMessage) {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'object' && !(value instanceof ChatMessage)
        ? ChatMessage.fromNotch(value).toString()
        : String(value);
    return text.replace(FORMATTING_CODE_PATTERN, '').trim();
}

/**
 * 一行的文字：分數自帶的顯示名稱 > 所屬 team 的前後綴 > 項目名稱本身。
 */
function entryText(bot, entry) {
    if (entry.displayName) return entry.displayName.toString();
    const team = bot.teamMap && bot.teamMap[entry.name];
    if (team) return team.displayName(entry.name).toString();
    return entry.name;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @returns {{title: string, lines: {score: number, text: string}[]}|null} 沒有 sidebar 時回傳 null
 */
function readSidebar(bot) {
    const sidebar = bot.scoreboard && bot.scoreboard.sidebar;
    const tracker = trackers.get(bot);
    if (!sidebar || !tracker) return null;

    const ChatMessage = require('prismarine-chat')(bot.registry);
    const entries = [...(tracker.objectives.get(sidebar.name)?.values() ?? [])];
    entries.sort((a, b) => b.value - a.value);

    const lines = entries.map(entry => ({
        score: entry.value,
        text: toPlainText(entryText(bot, entry), ChatMessage)
    }));
    return { title: toPlainText(sidebar.title, ChatMessage), lines };
}

module.exports = { installSidebarTracker, readSidebar };
