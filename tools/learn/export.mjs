// 把教學網站帶到另一個專案。
//   node tools/learn/export.mjs <目標專案根目錄>            第一次：引擎 + 課程範本 + 啟動檔
//   node tools/learn/export.mjs <目標專案根目錄> --update   只更新引擎
// 任何情況都不會覆蓋目標專案已經存在的 course/（教材與學習進度）和啟動檔。
import { cpSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LEARN_DIR, ROOT } from "./content.mjs";

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
const args = process.argv.slice(2);
const update = args.includes("--update");
const target = args.find((a) => !a.startsWith("--"));
if (!target) fail("用法：node tools/learn/export.mjs <目標專案根目錄> [--update]");
const project = resolve(target);
if (!existsSync(project) || !statSync(project).isDirectory()) fail(`找不到資料夾：${project}`);
if (project === ROOT) fail("目標不能是目前這個專案。");

const dest = join(project, "tools", "learn");
const hasEngine = existsSync(join(dest, "serve.mjs"));
if (hasEngine && !update) fail(`${dest} 已經有教學網站。要更新引擎請加 --update。`);
if (!hasEngine && existsSync(dest) && readdirSync(dest).some((n) => n !== "course")) fail(`${dest} 有其他東西，請先確認內容。`);

for (const name of readdirSync(LEARN_DIR)) {
  if (name !== "course") cpSync(join(LEARN_DIR, name), join(dest, name), { recursive: true });
}
const course = join(dest, "course");
if (!existsSync(course)) {
  cpSync(join(LEARN_DIR, "template"), course, { recursive: true });
  console.log("已建立課程範本：tools/learn/course/");
}
// 啟動檔放在專案根目錄；已經有 learn*.cmd（改過名字也算）就不動。
if (!readdirSync(project).some((n) => /^learn.*\.cmd$/i.test(n))) {
  const script = ["@echo off", 'cd /d "%~dp0"', "node tools\\learn\\serve.mjs", "if errorlevel 1 pause", ""];
  writeFileSync(join(project, "learn(開啟教學網站).cmd"), script.join("\r\n"));
}
console.log(`完成：${dest}\n下一步：改 course/course.mjs，照 tools/learn/WRITING.md 寫教材，然後 node tools/learn/check.mjs。`);
