// 教學網站的畫面與進度（通用）。教材內容在 ../course/，這裡只負責顯示與存檔。
import { escapeHtml, highlight, markdown, vscodeLink } from "./markdown.js";
import { button, check, el, number, stepper } from "./ui.js";

const $ = (s) => document.querySelector(s);
let course; // { title, subtitle, progressPath, stages, errors, root }
let widgets = {}; // 課程自己的互動模擬器（course/widgets.mjs）
let lessons = []; // 依順序攤平，每堂課附上 stage 與可打勾項目
let progress;

// --- 工具 -------------------------------------------------------------------

// 用內容算出固定代號：調整課程順序、插入小節，原本的打勾不會跑掉。
function hash(s) {
  let h = 5381;
  for (const c of s) h = ((h * 33) ^ c.codePointAt(0)) >>> 0;
  return h.toString(36);
}

async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.status);
  return data;
}

// --- 進度 -------------------------------------------------------------------

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  $("#saved").textContent = "存檔中…";
  saveTimer = setTimeout(flush, 300);
}

async function flush() {
  saveTimer = 0;
  try {
    await api("/api/progress", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(progress), keepalive: true });
    $("#saved").textContent = `已存檔 ${new Date().toTimeString().slice(0, 5)}`;
    $("#saved").className = "";
  } catch {
    $("#saved").textContent = "存檔失敗：教學網站的視窗關了嗎？";
    $("#saved").className = "err";
    saveTimer = setTimeout(flush, 5000);
  }
}
addEventListener("pagehide", () => { if (saveTimer) { clearTimeout(saveTimer); flush(); } });

function setDone(key, on) {
  if (on) progress.done[key] ??= new Date().toISOString().slice(0, 10);
  else delete progress.done[key];
  save();
  renderNav();
}

/** 一堂課裡所有要完成的項目：每個小節、每題測驗、每個動手做。 */
function itemsOf(lesson) {
  const items = [];
  for (const s of lesson.sections) {
    s.key = `${lesson.id}/s/${hash(s.title)}`;
    items.push(s.key);
    for (const b of s.blocks) {
      if (b.type === "quiz") b.key = `${lesson.id}/q/${hash(b.q)}`;
      if (b.type === "task") b.key = `${lesson.id}/t/${hash(b.text)}`;
      if (b.key) items.push(b.key);
    }
  }
  return items;
}

const doneCount = (lesson) => lesson.items.filter((k) => progress.done[k]).length;
const isComplete = (lesson) => doneCount(lesson) === lesson.items.length;

// --- 側欄 -------------------------------------------------------------------

function renderNav() {
  const q = $("#filter").value.trim().toLowerCase();
  const current = location.hash.match(/^#\/l\/(.+)$/)?.[1];
  const nav = $("#nav");
  const scroll = nav.scrollTop;
  nav.textContent = "";
  for (const stage of course.stages) {
    const found = stage.lessons.filter((l) => !q || l.search.includes(q));
    if (!found.length) continue;
    nav.append(el("h4", {}, stage.title));
    for (const l of found) {
      const n = doneCount(l);
      const state = isComplete(l) ? "done" : n ? "part" : "";
      nav.append(el("a", { href: `#/l/${l.id}`, class: l.id === current ? "on" : "" },
        el("span", { class: `mark ${state}` }, isComplete(l) ? "✔" : n ? "◐" : "○"),
        el("span", {}, `${l.index + 1}. ${l.title}${progress.flags[l.id] ? " 🚩" : ""}`)));
    }
  }
  nav.scrollTop = scroll;
  $("#total").replaceChildren(...progressBar());
}

function progressBar() {
  const all = lessons.reduce((n, l) => n + l.items.length, 0);
  const done = lessons.reduce((n, l) => n + doneCount(l), 0);
  const pct = all ? Math.floor((done / all) * 100) : 0;
  return [
    el("div", { class: "muted" }, `完成 ${lessons.filter(isComplete).length} / ${lessons.length} 課　${done} / ${all} 項（${pct}%）`),
    el("div", { class: "bar" }, el("i", { style: `width:${pct}%` })),
  ];
}

// --- 首頁 -------------------------------------------------------------------

function renderHome() {
  const last = lessons.find((l) => l.id === progress.last && !isComplete(l));
  const next = last ?? lessons.find((l) => !isComplete(l));
  const minutes = lessons.filter((l) => !isComplete(l)).reduce((n, l) => n + l.minutes, 0);
  const page = [
    el("h1", {}, course.title),
    el("p", { class: "muted" }, course.subtitle),
    el("div", { class: "card" }, ...progressBar(),
      next ? el("p", {}, "下一課：", el("a", { href: `#/l/${next.id}` }, `${next.index + 1}. ${next.title}`), `（約 ${next.minutes} 分鐘）`) : el("p", {}, "全部完成了！去「複習與筆記」抽幾題考考自己。"),
      el("div", { class: "muted" }, `剩下的課程約 ${(minutes / 60).toFixed(1)} 小時。每天一兩課就好。`)),
    el("div", { class: "card", html: markdown([
      "### 怎麼用",
      "1. 每個小節讀完、真的看懂了，勾選底下的「看懂了」。",
      "2. 測驗答對、「動手做」做完打勾，整堂課才算完成（✔）。",
      "3. 看不懂就勾「🚩 之後回來」，或按「複製提問」把問題貼給 Claude。",
      "4. 程式片段右上角可以直接在 VS Code 打開那一行。",
      `5. 進度自動存在 \`${course.progressPath}\`。`,
    ].join("\n"), course.root) }),
  ];
  for (const stage of course.stages) {
    const n = stage.lessons.filter(isComplete).length;
    page.push(el("div", { class: "card" }, el("h2", {}, `${stage.title}　`, el("span", { class: "muted" }, `${n} / ${stage.lessons.length}`)),
      ...stage.lessons.map((l) => el("div", {},
        el("span", { class: `mark ${isComplete(l) ? "done" : ""}` }, isComplete(l) ? "✔ " : "○ "),
        el("a", { href: `#/l/${l.id}` }, `${l.index + 1}. ${l.title}`),
        el("span", { class: "muted" }, `　${l.summary}`)))));
  }
  return page;
}

// --- 課程 -------------------------------------------------------------------

function renderCode(b) {
  const lines = b.code.split("\n").map((l, i) => `<span class="ln"><b>${b.line + i}</b><span>${highlight(l, b.lang) || " "}</span></span>`);
  return el("div", { class: "code" },
    b.note && el("p", { class: "note", html: markdown(b.note, course.root) }),
    el("header", {}, el("span", { html: vscodeLink(course.root, b.file, b.line, `${b.file} ↗`) }), el("span", {}, `第 ${b.line}–${b.line + lines.length - 1} 行`)),
    el("pre", { html: `<code>${lines.join("")}</code>` }));
}

function renderQuiz(b, onChange) {
  const why = el("div", { class: "why" });
  const box = el("div", { class: "quiz" }, el("div", { html: `<span class="tag">測驗</span>${escapeHtml(b.q)}` }));
  const opts = el("div", { class: "opts" });
  const order = b.options.map((_, i) => i).sort(() => Math.random() - 0.5);
  const solved = () => {
    for (const btn of opts.children) if (Number(btn.dataset.i) === b.answer) btn.classList.add("right");
    why.textContent = `✔ 答對了。${b.why}`;
  };
  for (const i of order) {
    opts.append(el("button", {
      type: "button", "data-i": i,
      onclick: (e) => {
        if (i === b.answer) {
          setDone(b.key, true);
          solved();
          onChange();
        } else {
          e.currentTarget.classList.add("wrong");
          progress.wrong[b.key] = (progress.wrong[b.key] ?? 0) + 1;
          save();
          why.textContent = "✘ 再想想。可以回頭看上面的說明。";
        }
      },
    }, b.options[i]));
  }
  box.append(opts, why);
  if (progress.done[b.key]) solved();
  return box;
}

function renderTask(b, onChange) {
  return el("div", { class: "task" },
    el("div", { html: `<span class="tag">動手做</span>${markdown(b.text, course.root)}` }),
    el("label", {}, el("input", { type: "checkbox", checked: !!progress.done[b.key], onchange: (e) => { setDone(b.key, e.target.checked); onChange(); } }), "我做完了"));
}

function renderBlock(b, onChange) {
  if (b.type === "md") return el("div", { html: markdown(b.text, course.root) });
  if (b.type === "code") return renderCode(b);
  if (b.type === "quiz") return renderQuiz(b, onChange);
  if (b.type === "task") return renderTask(b, onChange);
  const box = el("div", { class: "widget" }, el("span", { class: "tag" }, "互動"));
  const sim = (name, body) => api(`/api/sim/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  widgets[b.name]?.(box, { el, button, number, check, stepper, sim });
  return box;
}

function askClaude(lesson, section, button) {
  const files = [...new Set(section.blocks.filter((b) => b.type === "code").map((b) => b.file))];
  const text = `我正在讀「${course.title}」第 ${lesson.index + 1} 課「${lesson.title}」的小節「${section.title}」。` +
    `${files.length ? `相關檔案：${files.join("、")}。` : ""}請用程式新手聽得懂的方式解釋。我不懂的地方是：`;
  navigator.clipboard.writeText(text).then(() => { button.textContent = "已複製，貼到 Claude 吧"; });
}

function renderLesson(lesson) {
  progress.last = lesson.id;
  save();
  const status = el("div", {});
  const sections = [];
  const refresh = () => {
    status.replaceChildren(el("div", { class: "muted" }, isComplete(lesson) ? "✔ 這堂課完成了" : `本課進度 ${doneCount(lesson)} / ${lesson.items.length}`),
      el("div", { class: "bar" }, el("i", { style: `width:${(doneCount(lesson) / lesson.items.length) * 100}%` })));
    for (const [s, node] of sections) node.classList.toggle("done", !!progress.done[s.key]);
  };
  for (const s of lesson.sections) {
    const node = el("section", { class: "sec" }, el("h2", {}, s.title), ...s.blocks.map((b) => renderBlock(b, refresh)),
      el("div", { class: "sec-foot" },
        el("label", {}, el("input", { type: "checkbox", checked: !!progress.done[s.key], onchange: (e) => { setDone(s.key, e.target.checked); refresh(); } }), " 這一節看懂了"),
        el("button", { type: "button", onclick: (e) => askClaude(lesson, s, e.currentTarget) }, "複製提問")));
    sections.push([s, node]);
  }
  refresh();
  const prev = lessons[lesson.index - 1];
  const next = lessons[lesson.index + 1];
  const notes = el("textarea", { rows: 4, placeholder: "用自己的話寫下重點或疑問（寫得出來才是真的懂了）" });
  notes.value = progress.notes[lesson.id] ?? "";
  notes.addEventListener("input", () => {
    if (notes.value.trim()) progress.notes[lesson.id] = notes.value;
    else delete progress.notes[lesson.id];
    save();
  });
  return [
    el("div", { class: "muted" }, `${lesson.stage}　第 ${lesson.index + 1} 課　約 ${lesson.minutes} 分鐘`),
    el("h1", {}, lesson.title),
    el("p", { class: "muted" }, lesson.summary),
    status,
    ...sections.map(([, node]) => node),
    el("div", { class: "card" }, el("h2", {}, "我的筆記"), notes,
      el("label", {}, el("input", { type: "checkbox", checked: !!progress.flags[lesson.id], onchange: (e) => {
        if (e.target.checked) progress.flags[lesson.id] = true;
        else delete progress.flags[lesson.id];
        save();
        renderNav();
      } }), " 🚩 這課還有不懂的地方，之後回來")),
    el("div", { class: "pager" },
      prev ? el("a", { href: `#/l/${prev.id}` }, `← ${prev.title}`) : el("span"),
      next ? el("a", { href: `#/l/${next.id}` }, `${next.title} →`) : el("a", { href: "#/" }, "回首頁")),
  ];
}

// --- 複習 -------------------------------------------------------------------

function renderReview() {
  const solved = lessons.flatMap((l) => l.sections.flatMap((s) => s.blocks.filter((b) => b.type === "quiz" && progress.done[b.key]).map((b) => ({ l, b }))));
  // 以前答錯過的優先抽。
  const picked = solved.map((x) => ({ ...x, w: Math.random() + (progress.wrong[x.b.key] ?? 0) * 0.5 })).sort((a, b) => b.w - a.w).slice(0, 5);
  const quizzes = picked.map(({ l, b }) => {
    // 複習題用暫時的代號：答題不影響原本的進度。
    const copy = { ...b, key: `review/${b.key}` };
    delete progress.done[copy.key];
    return el("div", {}, el("a", { class: "muted", href: `#/l/${l.id}` }, `出自：${l.title}`), renderQuiz(copy, () => { delete progress.done[copy.key]; save(); }));
  });
  const marked = lessons.filter((l) => progress.flags[l.id] || progress.notes[l.id]);
  return [
    el("h1", {}, "複習與筆記"),
    el("div", { class: "card" }, el("h2", {}, "隨機複習 5 題"),
      ...(quizzes.length ? [...quizzes, el("button", { type: "button", class: "primary", onclick: route }, "換一組")] : [el("p", {}, "先去上幾堂課，答對過的題目會出現在這裡。")])),
    el("div", { class: "card" }, el("h2", {}, "🚩 與筆記"),
      ...(marked.length ? marked.map((l) => el("div", {},
        el("h3", {}, el("a", { href: `#/l/${l.id}` }, `${progress.flags[l.id] ? "🚩 " : ""}${l.index + 1}. ${l.title}`)),
        el("div", { html: markdown(progress.notes[l.id] ?? "", course.root) }))) : [el("p", {}, "還沒有。")])),
  ];
}

// --- 路由 -------------------------------------------------------------------

function route() {
  const lesson = lessons.find((l) => `#/l/${l.id}` === location.hash);
  const page = lesson ? renderLesson(lesson) : location.hash === "#/review" ? renderReview() : renderHome();
  $("#main").replaceChildren(
    ...(course.errors.length ? [el("div", { class: "card" }, `⚠ 教材有 ${course.errors.length} 處和程式對不上（請 Claude 更新教材）：`, el("pre", { class: "plain" }, course.errors.join("\n")))] : []),
    ...page);
  document.title = lesson ? `${lesson.title}｜${course.title}` : course.title;
  document.body.classList.remove("open");
  renderNav();
  scrollTo(0, 0);
}

async function boot() {
  [course, progress, { default: widgets }] = await Promise.all([api("/api/course"), api("/api/progress"), import("/course/widgets.mjs")]);
  $("#brand").textContent = course.title;
  for (const stage of course.stages) {
    for (const l of stage.lessons) {
      l.stage = stage.title;
      l.index = lessons.push(l) - 1;
      l.items = itemsOf(l);
      l.search = JSON.stringify([l.title, l.summary, l.sections]).toLowerCase();
    }
  }
  addEventListener("hashchange", route);
  $("#filter").addEventListener("input", renderNav);
  $("#menu").addEventListener("click", () => document.body.classList.toggle("open"));
  route();
}

boot().catch((e) => { $("#main").textContent = `載入失敗：${e.message}`; });
