// 教材健康檢查：引用的檔案／函式是否還在、測驗格式、模擬器名稱、沒教到的程式檔、引擎是否保持通用。
//   node tools/learn/check.mjs      有錯誤時結束代碼 1
// 改過程式（改函式名、搬檔案、新增腳本）後跑一次。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { COURSE_DIR, LEARN_DIR, ROOT, loadConfig, loadCourse } from "./content.mjs";

const config = await loadConfig();
const { stages, widgets, errors } = loadCourse();

const widgetFile = join(COURSE_DIR, "widgets.mjs");
const defined = existsSync(widgetFile) ? (await import(pathToFileURL(widgetFile).href)).default : {};
for (const name of widgets) {
  if (!Object.hasOwn(defined, name)) errors.push(`沒有這個模擬器：${name}`);
}

function files(dir, skip) {
  return readdirSync(dir).filter((name) => !skip.includes(name)).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p, skip) : [p];
  });
}
const rel = (p) => relative(ROOT, p).split(sep).join("/");

// 引擎要能整包搬到別的專案：course/ 以外的程式不能出現專案專屬的字。
for (const p of files(LEARN_DIR, ["course"]).filter((p) => /\.(m?js|html|css)$/.test(p))) {
  const source = readFileSync(p, "utf8");
  for (const word of config.engineForbidden) {
    if (source.includes(word)) errors.push(`${rel(p)}：通用引擎出現專案專屬的「${word}」，請移到 course/`);
  }
}

// 教材涵蓋範圍：每支腳本至少要在某堂課裡提到（只提醒，不算錯誤）。
const allText = JSON.stringify(stages);
const { dirs = [], pattern, skip = [] } = config.coverage ?? {};
const missing = dirs.flatMap((d) => files(join(ROOT, d), skip)).filter((p) => pattern.test(p)).map(rel)
  .filter((s) => !allText.includes(s.split("/").at(-1)));

const lessons = stages.flatMap((s) => s.lessons);
const blocks = lessons.flatMap((l) => l.sections.flatMap((s) => s.blocks));
const count = (type) => blocks.filter((b) => b.type === type).length;
console.log(`${stages.length} 個階段、${lessons.length} 堂課、${lessons.reduce((n, l) => n + l.sections.length, 0)} 個小節`);
console.log(`程式片段 ${count("code")}、測驗 ${count("quiz")}、動手做 ${count("task")}、模擬器 ${count("widget")}`);
console.log(`預估時間 ${(lessons.reduce((n, l) => n + l.minutes, 0) / 60).toFixed(1)} 小時`);
if (missing.length) console.log(`\n提醒：這些腳本還沒有任何一堂課提到：\n  ${missing.join("\n  ")}`);
if (errors.length) {
  console.error(`\n${errors.length} 個問題：\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log("\n教材檢查通過");
