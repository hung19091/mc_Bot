// 教材讀取：把 course/lessons/*.md 解析成課程資料，並從「目前的原始碼」抽出程式片段。
// 本資料夾（course/ 以外）是通用引擎，不放任何專案專屬的內容；專案的東西都在 course/。
// serve.mjs（網站）與 check.mjs（檢查教材是否跟得上程式）共用這一份。
//
// 教材格式：
//   % 階段名稱                       檔案第一行；一個檔案 = 一個階段
//   # 課程id | 課程標題              一堂課
//   > 一句話摘要 | 分鐘數
//   ## 小節標題                      一個小節（網頁上有「看懂了」打勾）
//   ```code      file: / at: / from: / to: / note:      即時抽出原始碼
//   ```quiz      q: / - 錯的選項 / * 對的選項 / why:    小測驗
//   ```task      動手做（Markdown）
//   ```widget    互動模擬器名稱（定義在 course/widgets.mjs）
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LEARN_DIR = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(LEARN_DIR, "..", "..");
export const COURSE_DIR = join(LEARN_DIR, "course");
const LESSON_DIR = join(COURSE_DIR, "lessons");

/** 專案設定（course/course.mjs），沒寫的欄位用預設值。 */
export async function loadConfig() {
  const { default: config } = await import(pathToFileURL(join(COURSE_DIR, "course.mjs")).href);
  // 沒指定連接埠時，由專案路徑算出固定的值，不同專案的教學網站不會撞在一起。
  const port = 8700 + ([...ROOT].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0) % 200);
  return { title: "專案教學", subtitle: "", port, sims: {}, coverage: null, engineForbidden: [], ...config };
}

// 教材絕對不能引用的檔案（機密設定、金鑰）。
const SECRET = /(^|\/)(\.env(?!\.example)|\.secret|\.firebaserc|export_credentials)|\.(keystore|jks|pem|p12|pfx)$/i;

/** 讀取全部課程。回傳 { stages: [{ title, lessons }], widgets: Set, errors: [] } */
export function loadCourse() {
  const errors = [];
  const widgets = new Set();
  const ids = new Set();
  const stages = [];
  for (const file of readdirSync(LESSON_DIR).filter((f) => f.endsWith(".md")).sort()) {
    const stage = parseStage(file, readFileSync(join(LESSON_DIR, file), "utf8"), errors, widgets);
    for (const l of stage.lessons) {
      if (ids.has(l.id)) errors.push(`${file}: 課程 id 重複：${l.id}`);
      ids.add(l.id);
    }
    stages.push(stage);
  }
  return { stages, widgets, errors };
}

function parseStage(file, source, errors, widgets) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const stage = { title: file, lessons: [] };
  let lesson = null;
  let section = null;
  let text = [];

  const flushText = () => {
    const md = text.join("\n").trim();
    text = [];
    if (!md) return;
    if (!section) errors.push(`${file}: 「${lesson?.title ?? "?"}」有不在任何 ## 小節裡的文字：${md.slice(0, 30)}`);
    else section.blocks.push({ type: "md", text: md });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 教材區塊用三個以上的反引號；區塊內文若要放一般的 ``` 範例，外層用四個。
    const fence = line.match(/^(`{3,})(\w*)\s*$/);
    if (fence) {
      const body = [];
      let j = i + 1;
      while (j < lines.length && lines[j].trimEnd() !== fence[1]) body.push(lines[j++]);
      if (j >= lines.length) errors.push(`${file}:${i + 1} 區塊沒有結束`);
      const kind = fence[2];
      if (["code", "quiz", "task", "widget"].includes(kind)) {
        flushText();
        if (!section) errors.push(`${file}:${i + 1} 區塊要放在 ## 小節裡`);
        else section.blocks.push(parseBlock(kind, body, `${file}:${i + 1}`, errors, widgets));
      } else {
        text.push(line, ...body, fence[1]); // 一般 Markdown 程式碼區塊
      }
      i = j;
      continue;
    }
    if (i === 0 && line.startsWith("% ")) {
      stage.title = line.slice(2).trim();
    } else if (/^# [\w-]+ \| /.test(line)) {
      flushText();
      const [id, title] = line.slice(2).split(" | ");
      lesson = { id: id.trim(), title: title.trim(), summary: "", minutes: 10, sections: [] };
      stage.lessons.push(lesson);
      section = null;
    } else if (lesson && !section && line.startsWith("> ")) {
      const [summary, minutes] = line.slice(2).split(" | ");
      lesson.summary = summary.trim();
      lesson.minutes = parseInt(minutes, 10) || 10;
    } else if (line.startsWith("## ")) {
      flushText();
      if (!lesson) errors.push(`${file}:${i + 1} 小節出現在課程之前`);
      else {
        section = { title: line.slice(3).trim(), blocks: [] };
        lesson.sections.push(section);
      }
    } else {
      text.push(line);
    }
  }
  flushText();
  return stage;
}

function parseBlock(kind, body, where, errors, widgets) {
  if (kind === "task") return { type: "task", text: body.join("\n").trim() };
  if (kind === "widget") {
    const name = body.join("").trim();
    widgets.add(name);
    return { type: "widget", name };
  }
  if (kind === "quiz") {
    const quiz = { type: "quiz", q: "", options: [], answer: -1, why: "" };
    for (const l of body) {
      if (l.startsWith("q: ")) quiz.q = l.slice(3);
      else if (l.startsWith("why: ")) quiz.why = l.slice(5);
      else if (/^[-*] /.test(l)) {
        if (l[0] === "*") {
          if (quiz.answer >= 0) errors.push(`${where} 測驗只能有一個正確答案`);
          quiz.answer = quiz.options.length;
        }
        quiz.options.push(l.slice(2));
      }
    }
    if (!quiz.q || quiz.options.length < 2 || quiz.answer < 0) errors.push(`${where} 測驗格式不完整`);
    return quiz;
  }
  const spec = {};
  for (const l of body) {
    const m = l.match(/^(file|at|from|to|note): (.*)$/);
    if (m) spec[m[1]] = m[2];
    else if (l.trim()) errors.push(`${where} code 區塊看不懂這行：${l}`);
  }
  return extractCode(spec, where, errors);
}

/** 依 spec 從目前的原始碼抽出片段。找不到就記一筆錯誤（代表程式改了、教材要跟著改）。 */
export function extractCode(spec, where, errors) {
  const block = { type: "code", file: spec.file ?? "", note: spec.note ?? "", line: 1, code: "", lang: "" };
  const fail = (msg) => {
    errors.push(`${where} ${msg}`);
    block.code = `（${msg}）`;
    return block;
  };
  const path = resolve(ROOT, block.file);
  const rel = relative(ROOT, path).split(sep).join("/");
  if (!block.file || rel.startsWith("..")) return fail(`檔案路徑不合法：${block.file}`);
  if (SECRET.test(rel)) return fail(`不可以引用機密檔案：${rel}`);
  let lines;
  try {
    lines = readFileSync(path, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  } catch {
    return fail(`找不到檔案：${block.file}`);
  }
  block.lang = extname(path).slice(1);
  let start = 0;
  let end = lines.length;
  if (spec.at) {
    start = findLine(lines, spec.at, 0);
    if (start < 0) return fail(`${block.file} 找不到：${spec.at}`);
    end = blockEnd(lines, start);
    while (start > 0 && /^\s*(##|\/\/|\/\*\*| \*)/.test(lines[start - 1])) start--; // 帶上說明註解
  } else if (spec.from) {
    start = findLine(lines, spec.from, 0);
    if (start < 0) return fail(`${block.file} 找不到：${spec.from}`);
    if (spec.to) {
      const t = findLine(lines, spec.to, start + 1);
      if (t < 0) return fail(`${block.file} 找不到結尾：${spec.to}`);
      end = t + 1;
    }
  }
  const part = lines.slice(start, end);
  while (part.length && !part.at(-1).trim()) part.pop();
  block.line = start + 1;
  block.code = part.join("\n");
  return block;
}

/** 優先找「去掉縮排後以 anchor 開頭」的行，找不到才找包含 anchor 的行。 */
function findLine(lines, anchor, from) {
  for (const match of [(l) => l.trimStart().startsWith(anchor), (l) => l.includes(anchor)]) {
    for (let i = from; i < lines.length; i++) if (match(lines[i])) return i;
  }
  return -1;
}

/** 以縮排判斷一個區塊（函式、常數字典…）到哪裡結束。 */
function blockEnd(lines, start) {
  const indent = (l) => l.length - l.trimStart().length;
  const base = indent(lines[start]);
  let i = start + 1;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || indent(l) > base) continue;
    if (indent(l) === base && /^[)\]}]/.test(l.trim())) {
      if (/[([{]\s*$/.test(l)) continue; // 例如 `}) => {`：後面還有內容
      return i + 1;
    }
    break;
  }
  return i;
}
