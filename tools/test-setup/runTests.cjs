// npm test 的入口：照開關決定測試怎麼跑。
//
//   parallel（並行，預設）：每個測試檔一個程序、同時跑，約 10 秒；測試裡印的小黑窗訊息會關掉（原因見 quietConsole.cjs）
//   serial（串聯，原本的跑法）：全部在同一個程序裡一個接一個跑，約 40 秒；訊息照常印出來，查問題用
//
// 並行失敗時自動改串聯重跑失敗的那幾個檔（訊息打開），最後回報是哪一種：
//   - 串聯重跑通過 → 並行才會出的問題（輸出亂掉、偶發的時間問題），這次算通過，但會印警告；常常發生就把 DEFAULT_MODE 改成 serial
//   - 串聯也失敗 → 真的壞了，看串聯印出來的訊息查
//
// 切換：
//   - 長期換：改下面的 DEFAULT_MODE
//   - 臨時跑一次：npm run test:serial、npm run test:parallel，或設環境變數 TEST_MODE=serial
//   - 只跑某幾個檔：npm test -- src/sort/sort.test.js（後面的參數原樣交給 node --test）
//   - 並行失敗不要自動重跑：TEST_NO_RETRY=1
//
// 每次跑完在 logs/測試紀錄.txt 加一行（時間、模式、測試數、失敗數、秒數、有沒有自動重跑和重跑結果），只留最近 HISTORY_KEEP 次。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const DEFAULT_MODE = 'parallel';

const ROOT = path.resolve(__dirname, '../..');
const HISTORY_FILE = path.join(ROOT, 'logs', '測試紀錄.txt');
const HISTORY_KEEP = 20;
const MODES = {
    parallel: ['--require', path.join(__dirname, 'quietConsole.cjs'), '--test'],
    serial: ['--test', '--test-isolation=none']
};

/** 跑一次 node --test：輸出照常印到畫面，也收起來給後面分析。 */
function run(mode, extra) {
    return new Promise((resolve) => {
        const env = { ...process.env };
        if (process.stdout.isTTY && !env.NO_COLOR) env.FORCE_COLOR = '1';
        const child = spawn(process.execPath, [
            '--require', path.join(__dirname, 'useTestConfig.cjs'), ...MODES[mode], '--test-reporter=spec', ...extra
        ], { cwd: ROOT, env, stdio: ['inherit', 'pipe', 'pipe'] });
        let output = '';
        const collect = (stream, target) => stream.on('data', (chunk) => {
            target.write(chunk);
            output += chunk.toString();
        });
        collect(child.stdout, process.stdout);
        collect(child.stderr, process.stderr);
        child.on('close', (code) => resolve({ code: code === null ? 1 : code, output }));
    });
}

/** 從測試輸出找出失敗的測試檔（相對路徑）。 */
function failedFiles(output) {
    // eslint-disable-next-line no-control-regex
    const text = output.replace(/\u001b\[[0-9;]*m/g, '');
    const files = new Set();
    for (const match of text.matchAll(/test at (.+?\.test\.c?js):\d+:\d+/g)) files.add(match[1].trim());
    for (const match of text.matchAll(/✖ (\S+?\.test\.c?js) \(/g)) files.add(match[1].trim());
    return [...files];
}

/** 從測試輸出讀出 { tests, fail, seconds }（讀不到的是 null）。 */
function readStats(output) {
    // eslint-disable-next-line no-control-regex
    const text = output.replace(/\u001b\[[0-9;]*m/g, '');
    const number = (label) => {
        const match = new RegExp(`ℹ ${label} ([\\d.]+)`).exec(text);
        return match ? Number(match[1]) : null;
    };
    const ms = number('duration_ms');
    return { tests: number('tests'), fail: number('fail'), seconds: ms === null ? null : Number((ms / 1000).toFixed(1)) };
}

const two = (n) => String(n).padStart(2, '0');
function timestamp(date = new Date()) {
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** 一次測試的紀錄文字。retry：並行失敗後串聯重跑的結果。 */
function historyLine({ mode, args, first, retry, date }) {
    const stats = readStats(first.output);
    const parts = [
        `[${timestamp(date)}]`,
        mode === 'parallel' ? '並行' : '串聯',
        `${stats.tests ?? '?'} 個`,
        first.code === 0 ? '✅ 全過' : `❌ 失敗 ${stats.fail ?? '?'}`,
        `${stats.seconds ?? '?'} 秒`
    ];
    const files = args.filter((arg) => !arg.startsWith('-'));
    if (files.length > 0) parts.push(`只跑 ${files.map((f) => path.basename(f)).join('、')}`);
    if (retry) {
        const failed = failedFiles(first.output).map((f) => path.basename(f));
        const again = readStats(retry.second.output);
        parts.push(`🔁 並行失敗${failed.length > 0 ? `（${failed.join('、')}）` : ''}${retry.garbled ? '［輸出亂掉］' : ''} → 串聯重跑${retry.second.code === 0 ? '通過（並行才有的問題）' : `也失敗 ${again.fail ?? '?'}（真的壞了）`}`);
    }
    return parts.join(' ｜ ');
}

/** 紀錄檔加一行，只留最近 HISTORY_KEEP 行。寫不進去不影響測試結果。 */
function appendHistory(line, file = HISTORY_FILE, keep = HISTORY_KEEP) {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean) : [];
        fs.writeFileSync(file, `${[...old, line].slice(-keep).join('\n')}\n`, 'utf8');
    } catch (err) {
        console.error(`⚠️ 測試紀錄寫不進去：${err.message}`);
    }
}

async function main() {
    const args = process.argv.slice(2);
    let mode = process.env.TEST_MODE || DEFAULT_MODE;
    const flag = args.findIndex((arg) => /^--(serial|parallel)$/.test(arg));
    if (flag >= 0) mode = args.splice(flag, 1)[0].slice(2);
    if (!MODES[mode]) {
        console.error(`❌ 不認得的測試模式：${mode}（只有 parallel、serial）`);
        return 1;
    }

    console.log(`🧪 測試模式：${mode === 'parallel' ? 'parallel（並行，訊息關掉；要看訊息用 npm run test:serial）' : 'serial（串聯）'}`);
    const date = new Date();
    const first = await run(mode, args);
    if (first.code === 0 || mode !== 'parallel' || process.env.TEST_NO_RETRY) {
        appendHistory(historyLine({ mode, args, first, date }));
        return first.code;
    }

    const files = failedFiles(first.output);
    const garbled = /Unable to deserialize cloned data/.test(first.output);
    const userFiles = args.filter((arg) => !arg.startsWith('-'));
    const retryFiles = files.length > 0 ? files : userFiles;
    console.log('\n🔁 ─────────────────────────────────────────────');
    console.log(`🔁 並行有失敗${files.length > 0 ? `（${files.join('、')}）` : '（找不到是哪個檔，全部重跑）'}${garbled ? '，其中有「輸出亂掉」的錯誤（並行模式的已知毛病）' : ''}`);
    console.log('🔁 自動改用串聯、打開訊息重跑一次，確認是並行的問題還是真的壞了：');
    const flags = args.filter((arg) => arg.startsWith('-'));
    const second = await run('serial', [...flags, ...retryFiles]);
    appendHistory(historyLine({ mode, args, first, retry: { second, garbled }, date }));

    console.log('\n📋 ─────────────────────────────────────────────');
    if (second.code === 0) {
        console.log(`⚠️ 結果：並行失敗，但串聯重跑通過 → 是並行模式才會出的問題${garbled ? '（輸出亂掉）' : '（偶發，可能是測試等待時間在並行時被拖慢）'}，程式本身沒壞，這次算通過。`);
        console.log('⚠️ 如果常常發生，把 tools/test-setup/runTests.cjs 的 DEFAULT_MODE 改成 serial。');
        return 0;
    }
    const still = failedFiles(second.output);
    console.log(`❌ 結果：串聯重跑也失敗${still.length > 0 ? `（${still.join('、')}）` : ''} → 真的壞了，詳細訊息看上面串聯那段。`);
    return second.code;
}

if (require.main === module) {
    main().then((code) => process.exit(code), (err) => {
        console.error('❌ 測試入口出錯：', err);
        process.exit(1);
    });
}

module.exports = { historyLine, appendHistory, readStats, failedFiles, HISTORY_KEEP };
