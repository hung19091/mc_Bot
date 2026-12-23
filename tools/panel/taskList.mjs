// 控制台「任務規則」畫面：讀 tasks.js（跟 BOT 用同一套檢查），補上每條規則在第幾行、是不是在待新增區。
import { readFileSync } from "node:fs";

export const PENDING_MARKER = "// ===== 待新增 =====";

/**
 * 每條規則的行號和是否在待新增區。規則照檔案順序寫、每條一個 match: 時用第幾個 match: 對應；
 * 對不上（例如用程式組出規則）就改用 match 文字在檔案裡找。
 * @param {string} source tasks.js 原文
 * @param {object[]} rules
 * @returns {{line: number|null, pending: boolean}[]}
 */
export function locateRules(source, rules) {
  const lines = source.split(/\r?\n/);
  const markerLine = lines.findIndex((l) => l.includes(PENDING_MARKER)) + 1 || null; // 1 起算；沒有是 null
  const matchLines = [];
  lines.forEach((l, i) => {
    if (/^\s*(?:\{\s*)?match\s*:/.test(l) || /\{\s*match\s*:/.test(l)) matchLines.push(i + 1);
  });
  const byOrder = matchLines.length === rules.length;
  return rules.map((rule, index) => {
    let line = byOrder ? matchLines[index] : null;
    if (!line) {
      const first = [].concat(rule.match)[0];
      const at = first ? lines.findIndex((l) => l.includes(`'${first}'`) || l.includes(`"${first}"`)) : -1;
      line = at >= 0 ? at + 1 : null;
    }
    return { line, pending: Boolean(markerLine && line && line > markerLine) };
  });
}

/**
 * 讀 tasks.js：格式有錯回傳錯誤（BOT 也會保留舊規則），對的話回傳規則和位置。
 * @param {{loadTaskRules: (path: string) => {rules: object[]|null, errors: string[], warnings?: string[]}, TASKS_PATH: string}} taskRules
 */
export function readTaskList(taskRules) {
  const { rules, errors, warnings = [] } = taskRules.loadTaskRules(taskRules.TASKS_PATH);
  if (!rules) return { ok: false, errors, warnings: [], rules: [], path: taskRules.TASKS_PATH };
  const source = readFileSync(taskRules.TASKS_PATH, "utf8");
  const where = locateRules(source, rules);
  return {
    ok: true,
    errors: [],
    warnings,
    path: taskRules.TASKS_PATH,
    // JSON 化：規則本身就是純資料
    rules: rules.map((rule, index) => ({ index, ...where[index], rule: JSON.parse(JSON.stringify(rule)) }))
  };
}
