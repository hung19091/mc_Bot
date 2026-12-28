// 解析主人私訊指令。只接受伺服器私訊格式「[寄件者 -> 你] 內容」，且寄件者必須完全等於主人 ID。
// 公頻訊息前面會有玩家名稱或頭銜，無法偽造成以「[」開頭的系統訊息。
const PRIVATE_MESSAGE_PATTERN = /^\[([A-Za-z0-9_]{1,16}) -> (?:你|您)\]\s*(.*)$/;
// BOT 自己送出私訊的回顯：「[你 -> 對方] 內容」
const OWN_MESSAGE_PATTERN = /^\[(?:你|您) -> /;

// 伺服器傳送請求通知，例如 tpahere：「[系統] 主人ID 想要你傳送到 該玩家 的位置」
// tpa 預期為同樣開頭（[系統] 玩家 想要...傳送...），公頻訊息無法以「[系統]」開頭偽造。
const TELEPORT_REQUEST_PATTERN = /^\[系統\] ([A-Za-z0-9_]{1,16}) 想要.*傳送/;

const COMMANDS = new Set(['go', 'stop', 'storage', 'throw', 'board', 'task', 'here', 'reload', 'sethome', 'test', 'tptest', 'sortsetup', 'sortqueue', 'sortcheck', 'standscan']);
// 可以帶參數的指令：「sethome」「sethome 名稱」「set home 名稱」
const SET_HOME_PATTERN = /^set\s*home(?:\s+(\S+))?$/i;
// 試跑：「test 關鍵字」「test 關鍵字 秒數」，關鍵字可以有空白（例如 test 成熟收穫 甜莓 30）
const TEST_PATTERN = /^test\s+(.+)$/i;
// 傳送：「wp 名稱」（單打 wp 回用法），名稱不能有空白（避免夾帶其他指令）
const WARP_PATTERN = /^wp(?:\s+(\S+))?$/i;
// 轉帳給主人：「payme 數字」（單打 payme 或數字不對交給 masterCommands 回用法），參數不能有空白
const PAY_PATTERN = /^payme(?:\s+(\S+))?$/i;
// 主動私訊開關：「notify」切換、「notify on」「notify off」直接指定
const NOTIFY_PATTERN = /^notify(?:\s+(on|off))?$/i;
// 建築模式：「bp」「bp load 關鍵字」「bp test 5」…，子指令交給 src/build/buildCommands.js
const BUILD_PATTERN = /^bp(?:\s+(.*))?$/i;
// 自動合成：「make 中繼器 256」「make 中繼器」（做到材料用完）；也可以打「合成 中繼器 256」
const MAKE_PATTERN = /^(?:make|合成)(?:\s+(.*))?$/i;

/**
 * 解析私訊；不是主人送的、或不是已知指令時回傳 null。
 * @param {string} msg 已 trim 的訊息
 * @param {string} position messagestr 的位置（chat / system / game_info）
 * @param {string} masterId
 * @returns {{command: string|null, text: string, args: string}|null}
 *   command 為 null 代表是主人私訊但不是已知指令；args 是指令後面的參數（sethome、test、wp、payme、bp 用）
 */
function parseMasterMessage(msg, position, masterId) {
    if (position !== 'system' || OWN_MESSAGE_PATTERN.test(msg)) {
        return null;
    }

    const match = PRIVATE_MESSAGE_PATTERN.exec(msg);
    if (!match || match[1] !== masterId) {
        return null;
    }

    return parseCommandText(match[2]);
}

/**
 * 指令文字（私訊內容，或控制台按鈕／輸入框送來的）解析成 { command, text, args }；認不得的 command 是 null。
 * @param {string} rawText
 */
function parseCommandText(rawText) {
    const text = String(rawText).trim();
    const setHome = SET_HOME_PATTERN.exec(text);
    if (setHome) return { command: 'sethome', text, args: setHome[1] || '' };
    const warp = WARP_PATTERN.exec(text);
    if (warp) return { command: 'warp', text, args: warp[1] || '' };
    const pay = PAY_PATTERN.exec(text);
    if (pay) return { command: 'payme', text, args: pay[1] || '' };
    const notify = NOTIFY_PATTERN.exec(text);
    if (notify) return { command: 'notify', text, args: (notify[1] || '').toLowerCase() };
    const build = BUILD_PATTERN.exec(text);
    if (build) return { command: 'bp', text, args: (build[1] || '').trim() };
    const make = MAKE_PATTERN.exec(text);
    if (make) return { command: 'make', text, args: (make[1] || '').trim() };
    const fetchItem = /^(?:fetch|取物)\s+(.+)$/i.exec(text);
    if (fetchItem) return { command: 'fetch', text, args: fetchItem[1].trim() };
    // 倉庫拿：BOT 自己去地下倉儲拿（散裝不夠會開界伏盒），帶在身上；手動測試任務缺料時的取物
    const storageTake = /^(?:倉庫拿|stake)\s+(.+)$/i.exec(text);
    if (storageTake) return { command: 'stake', text, args: storageTake[1].trim() };
    const standScan = /^standscan(?:\s+(\d+))?$/i.exec(text);
    if (standScan) return { command: 'standscan', text, args: standScan[1] || '' };
    const sortSetup = /^sortsetup(?:\s+(\d+))?(?:\s+(\d+))?$/i.exec(text);
    if (sortSetup) return { command: 'sortsetup', text, args: [sortSetup[1], sortSetup[2]].filter(Boolean).join(' ') };
    const testRun = TEST_PATTERN.exec(text);
    if (testRun) return { command: 'test', text, args: testRun[1].trim() };
    const command = text.toLowerCase();
    return { command: COMMANDS.has(command) ? command : null, text, args: '' };
}

/**
 * 是否為主人送來的 tpa / tpahere 請求通知。
 * @param {string} msg 已 trim 的訊息
 * @param {string} position messagestr 的位置
 * @param {string} masterId
 * @returns {boolean}
 */
function isMasterTeleportRequest(msg, position, masterId) {
    if (position !== 'system') {
        return false;
    }
    const match = TELEPORT_REQUEST_PATTERN.exec(msg);
    return Boolean(match) && match[1] === masterId;
}

module.exports = { parseMasterMessage, parseCommandText, isMasterTeleportRequest, COMMANDS };
