// 收入統計：從 BOT 的記錄檔（logs/日期.txt）讀出每個任務賺了多少。
//   新記錄：💵 [收入] 【任務名】 +39887 本金 16699 加碼 23188 餘額 3133936（payout.js 每次完成都記）
//   舊記錄：✅ 任務 【任務名】 完成，綠寶石 +39,887（本金 16,699＋加碼 23,188），餘額 3,133,936。（主動私訊關著時才有）
// 同一筆兩種都有時用「任務名＋賺多少＋餘額」認出是同一筆，只算一次。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const num = (text) => Number(String(text).replace(/,/g, ""));
const TIME = /^\[(\d\d:\d\d:\d\d)/;
const NEW_LINE = /💵 \[收入\] (.+?) \+(\d+)(?: 本金 (\d+) 加碼 (\d+))? 餘額 (\d+)/;
const OLD_LINE = /✅ 任務 (.+?) 完成，綠寶石 \+([\d,]+)(?:（本金 ([\d,]+)＋加碼 ([\d,]+)）)?，餘額 ([\d,]+)/;
const NO_GAIN = /任務 (.+?) 結束了，但綠寶石沒有增加/;
const START = /(?:📋 \[任務\] 開始執行|✅ \[任務\] 接到任務)：(.+?)／/;
const SKIP = /⏭️ \[(?:任務|受傷撤退)\].*\/qskip/;

/**
 * 讀一天的記錄。
 * @param {string} text 記錄檔內容
 * @param {string} date YYYY-MM-DD（檔名）
 * @returns {{records: object[], skips: object[], noGain: object[]}}
 *   records：{ at, name, earned, reward, bonus, balance, durationMs }（at 是毫秒時間；durationMs 從開始執行算到發完獎，不知道是 null）
 */
export function parseIncomeLog(text, date) {
  const records = [];
  const skips = [];
  const noGain = [];
  const seen = new Set();
  const started = new Map(); // 任務名 → 這次第一次開始執行的時間
  for (const line of text.split(/\r?\n/)) {
    const time = TIME.exec(line);
    if (!time) continue;
    const at = new Date(`${date}T${time[1]}`).getTime();
    const start = START.exec(line);
    if (start) {
      if (!started.has(start[1].trim())) started.set(start[1].trim(), at);
      continue;
    }
    const m = NEW_LINE.exec(line) || OLD_LINE.exec(line);
    if (m) {
      const name = m[1].trim();
      const record = { at, name, earned: num(m[2]), reward: m[3] ? num(m[3]) : null, bonus: m[4] ? num(m[4]) : null, balance: num(m[5]), durationMs: null };
      const key = `${name}|${record.earned}|${record.balance}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const startAt = started.get(name);
      if (startAt !== undefined && at >= startAt) record.durationMs = at - startAt;
      started.delete(name);
      records.push(record);
      continue;
    }
    const none = NO_GAIN.exec(line);
    if (none) {
      noGain.push({ at, name: none[1].trim() });
      started.delete(none[1].trim());
      continue;
    }
    if (SKIP.test(line)) skips.push({ at });
  }
  return { records, skips, noGain };
}

/**
 * 讀最近 days 天的記錄（含今天）。
 * @param {string} dir 記錄檔資料夾
 * @param {number} days
 * @param {Date} [now]
 */
export function readIncome(dir, days, now = new Date()) {
  const result = { days: [], records: [], skips: [], noGain: [] };
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    result.days.push(date);
    const file = join(dir, `${date}.txt`);
    if (!existsSync(file)) continue;
    const day = parseIncomeLog(readFileSync(file, "utf8"), date);
    result.records.push(...day.records);
    result.skips.push(...day.skips);
    result.noGain.push(...day.noGain);
  }
  return result;
}

/** 記錄資料夾裡最早的一天（給網頁顯示「記錄從哪天開始」）。 */
export function firstLogDate(dir) {
  if (!existsSync(dir)) return null;
  const dates = readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.txt$/.test(f)).sort();
  return dates.length ? dates[0].slice(0, 10) : null;
}
