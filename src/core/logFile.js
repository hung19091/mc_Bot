// 把小黑窗的訊息同時存成檔案：logs/日期.txt（例如 logs/2026-12-20.txt），每行前面加上時間。
// 直接接在 stdout / stderr 上，console.log、console.error、套件自己印的錯誤都會記到；
// stderr 來的行（console.error、Node 的警告、程式崩潰的錯誤）多標一個 [錯誤]，方便搜尋。
// 程式崩潰、未處理的錯誤、結束時的代碼也會另外記一行，不改變原本的行為。
// 跨過午夜會自動換到新日期的檔案。用同步寫入：程式崩潰前最後幾行也來得及寫進去。
const fs = require('fs');
const path = require('path');

const LOG_CONFIG = {
    // 控制台同時開兩個 BOT 時，第二個 BOT 的記錄放在 logs/帳號名稱/（由控制台用 MC_BOT_LOG_DIR 指定）
    dir: process.env.MC_BOT_LOG_DIR || path.join(__dirname, '..', '..', 'logs')
};

const ANSI_PATTERN = /\x1b\[[0-9;]*[A-Za-z]/g;
const pad = (value, length = 2) => String(value).padStart(length, '0');

/** 檔名：本機日期 YYYY-MM-DD.txt */
function logFileName(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.txt`;
}

/** 一行記錄：[HH:MM:SS.mmm] 內容；錯誤輸出多標 [錯誤]。去掉顏色碼。 */
function formatLogLine(text, { error = false, date = new Date() } = {}) {
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
    return `[${time}]${error ? ' [錯誤]' : ''} ${text.replace(ANSI_PATTERN, '')}`;
}

let installed = false;
const RECENT_MAX = 300;
const recent = []; // 最近幾百行（不含時間），給卡住回報這類功能挑出最近的警告
const recentTimed = []; // 同樣幾百行，含時間（跟記錄檔一樣的格式），給另外存一份的事件記錄用

/** 最近印過、符合條件的幾行（新的在後），最多 limit 行。沒安裝記錄檔時是空的。 */
function recentLines(filter = () => true, limit = 5) {
    return recent.filter(filter).slice(-limit);
}

/** 最近 limit 行，含時間（跟記錄檔一樣）。沒安裝記錄檔時是空的。 */
function recentLogLines(limit = RECENT_MAX) {
    return recentTimed.slice(-limit);
}

/**
 * 另外存一份事件記錄（例如任務卡住）：logs/資料夾/日期_時分秒_名稱.txt。回傳檔案路徑，寫不進去回傳 null。
 * @param {string} folder 子資料夾，例如「卡住」
 * @param {string} name 檔名後段（會去掉不能當檔名的字）
 * @param {string} content
 */
function writeEventLog(folder, name, content, { dir = LOG_CONFIG.dir, date = new Date() } = {}) {
    try {
        const stamp = `${logFileName(date).replace('.txt', '')}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
        const safeName = String(name).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
        const target = path.join(dir, folder);
        fs.mkdirSync(target, { recursive: true });
        const file = path.join(target, `${stamp}_${safeName}.txt`);
        fs.writeFileSync(file, content, 'utf8');
        return file;
    } catch (err) {
        console.log(`⚠️ [記錄檔] 事件記錄寫入失敗：${err.message}`);
        return null;
    }
}

/**
 * 另外一份每天一檔的記錄（例如分類錯誤日誌）：logs/資料夾/日期.txt，一行一筆加上時間。寫不進去回傳 null。
 * @param {string} folder 子資料夾，例如「分類錯誤」
 * @param {string[]} lines
 */
function appendDailyLog(folder, lines, { dir = LOG_CONFIG.dir, date = new Date() } = {}) {
    try {
        const target = path.join(dir, folder);
        fs.mkdirSync(target, { recursive: true });
        const file = path.join(target, logFileName(date));
        fs.appendFileSync(file, lines.map((line) => `${formatLogLine(line, { date })}\n`).join(''), 'utf8');
        return file;
    } catch (err) {
        console.log(`⚠️ [記錄檔] ${folder} 記錄寫入失敗：${err.message}`);
        return null;
    }
}

/**
 * 開始記錄。重複呼叫不會重複安裝。
 * @param {{dir?: string}} [options]
 * @returns {string} 存放的資料夾
 */
function installLogFile({ dir = LOG_CONFIG.dir } = {}) {
    if (installed) return dir;
    installed = true;

    let writable = true;
    const append = (line) => {
        if (!writable) return;
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.appendFileSync(path.join(dir, logFileName()), `${line}\n`, 'utf8');
        } catch (err) {
            writable = false; // 寫不進去（磁碟滿、沒權限）就不再試，免得每行都報錯
            process.stderr.write(`⚠️ [記錄檔] 寫入失敗，之後不再寫入：${err.message}\n`);
        }
    };

    // 輸出可能被切成好幾段才印出一行，湊滿一整行再寫
    const hook = (stream, error) => {
        const original = stream.write.bind(stream);
        let pending = '';
        stream.write = (chunk, encoding, callback) => {
            try {
                const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(typeof encoding === 'string' ? encoding : 'utf8');
                pending += text;
                const lines = pending.split(/\r?\n/);
                pending = lines.pop();
                for (const line of lines) {
                    const formatted = formatLogLine(line, { error });
                    append(formatted);
                    recent.push(line.replace(ANSI_PATTERN, ''));
                    recentTimed.push(formatted);
                    if (recent.length > RECENT_MAX) recent.shift();
                    if (recentTimed.length > RECENT_MAX) recentTimed.shift();
                }
            } catch {
                // 記錄失敗不能影響小黑窗
            }
            return original(chunk, encoding, callback);
        };
        return () => {
            if (pending) append(formatLogLine(pending, { error }));
            pending = '';
        };
    };
    const flushOut = hook(process.stdout, false);
    const flushErr = hook(process.stderr, true);

    append(formatLogLine(`========== 程式啟動（Node ${process.version}，PID ${process.pid}）==========`));

    // 只旁聽、不接手：崩潰時照樣印到小黑窗並結束，這裡先把完整錯誤記下來
    process.on('uncaughtExceptionMonitor', (err, origin) => {
        const detail = err && err.stack ? err.stack : String(err);
        append(formatLogLine(`💥 程式崩潰（${origin}）：${detail}`, { error: true }));
    });
    process.on('exit', (code) => {
        flushOut();
        flushErr();
        append(formatLogLine(`========== 程式結束（代碼 ${code}）==========`, { error: code !== 0 }));
    });
    return dir;
}

module.exports = { LOG_CONFIG, logFileName, formatLogLine, installLogFile, recentLines, recentLogLines, writeEventLog, appendDailyLog };
