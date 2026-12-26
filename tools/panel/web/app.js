// 控制台網頁：從 /api/events 收即時記錄和狀態，按鈕和輸入框送 /api/bots/:id/command。
const MODE_TEXT = { mining: ["挖土中", "accent"], task: ["任務模式", "accent"], build: ["建築中", "accent"], retreat: ["受傷撤退中", "warn"], make: ["合成中", "accent"], idle: ["待命", ""] };
const LOG_KEEP = 3000;

const state = { bots: new Map(), active: localStorage.getItem("panel.active") || null, filter: "all", search: "", warnings: [] };
const TAB_MODE = { mining: "挖土", task: "任務", build: "建築", retreat: "撤退", make: "合成", idle: "待命" };
const $ = (id) => document.getElementById(id);
const cmdHistory = [];
const itemNames = {};      // 物品 id → 中文名（控制台從遊戲語言檔讀的）
const missingIcons = new Set();
let activeView = localStorage.getItem("panel.view") || "log";
let lastInventoryKey = "";
let historyIndex = -1;

/** 一行記錄屬於哪一類（決定顏色和篩選）。 */
function classify(entry) {
  const text = entry.text;
  if (entry.stream === "panel") return "panel";
  if (entry.stream === "err" || text.includes("❌") || text.includes("[錯誤]")) return "error";
  if (text.includes("⚠️")) return "warn";
  if (text.includes("💬")) return "chat";
  if (text.includes("📨") || text.includes("🖥️") || text.includes("↩️")) return "command";
  if (text.includes("✅")) return "ok";
  return "";
}

function matchesFilter(entry, kind) {
  const f = state.filter;
  if (state.search && !entry.text.toLowerCase().includes(state.search)) return false;
  if (f === "all") return true;
  if (f === "error") return kind === "error" || kind === "warn";
  if (f === "task") return /\[任務|\[抽獎|📈|💰/.test(entry.text);
  if (f === "chat") return kind === "chat";
  if (f === "command") return kind === "command";
  return true;
}

function lineElement(entry) {
  const kind = classify(entry);
  if (!matchesFilter(entry, kind)) return null;
  const div = document.createElement("div");
  div.className = `line ${kind}`;
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = entry.t;
  div.append(t, document.createTextNode(entry.text));
  return div;
}

const activeBot = () => state.bots.get(state.active);

function renderLog() {
  const log = $("log");
  log.textContent = "";
  const bot = activeBot();
  if (!bot) return;
  const fragment = document.createDocumentFragment();
  for (const entry of bot.logs) {
    const el = lineElement(entry);
    if (el) fragment.append(el);
  }
  log.append(fragment);
  log.scrollTop = log.scrollHeight;
}

function appendLog(botId, entry) {
  const bot = state.bots.get(botId);
  if (!bot) return;
  bot.logs.push(entry);
  if (bot.logs.length > LOG_KEEP) bot.logs.splice(0, bot.logs.length - LOG_KEEP);
  if (botId !== state.active) return;
  const el = lineElement(entry);
  if (!el) return;
  const log = $("log");
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(el);
  while (log.childElementCount > LOG_KEEP) log.firstChild.remove();
  if ($("autoscroll").checked && atBottom) log.scrollTop = log.scrollHeight;
}

function renderTabs() {
  const tabs = $("tabs");
  tabs.textContent = "";
  for (const bot of state.bots.values()) {
    const button = document.createElement("button");
    button.className = `tab${bot.id === state.active ? " active" : ""}`;
    button.setAttribute("role", "tab");
    const dot = document.createElement("span");
    dot.className = `dot${bot.status?.online ? " on" : bot.running ? " starting" : ""}`;
    button.append(dot, document.createTextNode(bot.label));
    // 分頁上就看得到在做什麼；要登入的掛 🔑（不用切過去才知道）
    const mode = document.createElement("span");
    mode.className = "tab-mode";
    mode.textContent = bot.status?.online ? TAB_MODE[bot.status.mode] || "—" : bot.running ? "連線中" : "未啟動";
    button.append(mode);
    if (bot.msa) {
      const key = document.createElement("span");
      key.className = "tab-key";
      key.title = "需要微軟登入";
      key.textContent = "🔑";
      button.append(key);
    }
    button.addEventListener("click", () => selectBot(bot.id));
    tabs.append(button);
  }
}

function selectBot(id) {
  state.active = id;
  localStorage.setItem("panel.active", id);
  lastInventoryKey = "";
  renderTabs();
  renderStatus();
  renderLog();
  renderViews();
}

// ---- 右邊畫面切換（即時記錄／背包…） ----
function selectView(view) {
  if (view === "rules") rulesView.data = null; // 切過來時重讀 tasks.js（可能剛改過）
  if (!document.getElementById(`view-${view}`)) view = "log";
  activeView = view;
  localStorage.setItem("panel.view", view);
  document.querySelectorAll(".view-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === view));
  document.querySelectorAll(".view").forEach((el) => { el.hidden = el.id !== `view-${view}`; });
  lastInventoryKey = "";
  if (view === "log") renderLog();
  renderViews();
}

function renderViews() {
  if (activeView === "inv") renderInventory();
  if (activeView === "income") loadIncome();
  if (activeView === "rules") renderRules();
}

// ---- 收入 ----
const income = { days: Number(localStorage.getItem("panel.incomeDays")) || 1, loadedAt: 0, key: "" };
const INCOME_REFRESH_MS = 60000;
const SVG_NS = "http://www.w3.org/2000/svg";

/** 數字縮寫：12,345 → 1.2萬（圖表軸和磚用）。 */
function shortNumber(n) {
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(1).replace(/\.0$/, "")}億`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1).replace(/\.0$/, "")}萬`;
  return Math.round(n).toLocaleString();
}
function durationText(ms) {
  if (!ms) return "—";
  const min = Math.round(ms / 60000);
  return min >= 60 ? `${Math.floor(min / 60)} 小時 ${min % 60} 分` : `${min} 分`;
}
const dayLabel = (date) => date.slice(5).replace("-", "/");

/** 收入畫面打開時：換 BOT、換範圍、或超過一分鐘才重新讀（每秒的狀態不會一直打 API）。 */
async function loadIncome(force = false) {
  const bot = activeBot();
  if (!bot) return;
  const key = `${bot.id}|${income.days}`;
  if (!force && key === income.key && Date.now() - income.loadedAt < INCOME_REFRESH_MS) return;
  income.key = key;
  income.loadedAt = Date.now();
  try {
    const res = await fetch(`/api/bots/${bot.id}/income?days=${income.days}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (income.key === key) renderIncome(data);
  } catch (err) {
    $("income-note").textContent = `讀不到記錄：${err.message}`;
  }
}

function renderIncome(data) {
  const records = data.records;
  const total = records.reduce((sum, r) => sum + r.earned, 0);
  const timed = records.filter((r) => r.durationMs);
  const workMs = timed.reduce((sum, r) => sum + r.durationMs, 0);
  const timedEarned = timed.reduce((sum, r) => sum + r.earned, 0);
  $("kpi-total").textContent = total.toLocaleString();
  $("kpi-count").textContent = records.length.toLocaleString();
  $("kpi-avg").textContent = records.length ? Math.round(total / records.length).toLocaleString() : "—";
  $("kpi-hour").textContent = workMs ? Math.round(timedEarned / (workMs / 3600000)).toLocaleString() : "—";
  $("kpi-skip").textContent = `${data.skips.length}／${data.noGain.length}`;
  $("income-note").textContent = data.firstDate ? `記錄從 ${data.firstDate} 開始・每分鐘更新` : "還沒有記錄檔";

  // 圖：今天看每小時，多天看每天
  let buckets;
  if (income.days === 1) {
    $("chart-title").textContent = "今天每小時收入";
    buckets = Array.from({ length: 24 }, (_, h) => ({ label: `${h}`, tip: `${h}:00 ～ ${h + 1}:00`, value: 0, count: 0 }));
    for (const r of records) {
      const b = buckets[new Date(r.at).getHours()];
      b.value += r.earned;
      b.count += 1;
    }
  } else {
    $("chart-title").textContent = `最近 ${income.days} 天每天收入`;
    const index = new Map(data.days.map((d, i) => [d, i]));
    buckets = data.days.map((d) => ({ label: dayLabel(d), tip: d, value: 0, count: 0 }));
    for (const r of records) {
      const d = new Date(r.at);
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const b = buckets[index.get(date)];
      if (b) { b.value += r.earned; b.count += 1; }
    }
  }
  drawBars($("income-chart"), buckets);

  // 依任務：合計多的在前面
  const byTask = new Map();
  for (const r of records) {
    const t = byTask.get(r.name) || { count: 0, total: 0, ms: 0, timed: 0 };
    t.count += 1;
    t.total += r.earned;
    if (r.durationMs) { t.ms += r.durationMs; t.timed += 1; }
    byTask.set(r.name, t);
  }
  fillTable($("income-by-task"), [...byTask.entries()].sort((a, b) => b[1].total - a[1].total).map(([name, t]) => [
    name, [t.count, "num"], [t.total.toLocaleString(), "num"], [Math.round(t.total / t.count).toLocaleString(), "num"],
    [t.timed ? durationText(t.ms / t.timed) : "—", "num dim"]
  ]), "這段時間沒有完成的任務");
  fillTable($("income-recent"), records.slice(-30).reverse().map((r) => {
    const d = new Date(r.at);
    const time = `${income.days === 1 ? "" : `${d.getMonth() + 1}/${d.getDate()} `}${d.toTimeString().slice(0, 5)}`;
    return [[time, "dim"], r.name, [r.earned.toLocaleString(), "num"], [r.bonus ? `+${r.bonus.toLocaleString()}` : "—", "num dim"]];
  }), "—");
}

function fillTable(table, rows, emptyText) {
  const body = table.tBodies[0];
  body.textContent = "";
  const heads = table.tHead.rows[0].cells;
  rows.forEach((cells) => cells.forEach((cell, i) => { if (Array.isArray(cell) && cell[1].includes("num")) heads[i].className = "num"; }));
  if (rows.length === 0) {
    const tr = body.insertRow();
    const td = tr.insertCell();
    td.colSpan = heads.length;
    td.className = "dim";
    td.textContent = emptyText;
    return;
  }
  for (const cells of rows) {
    const tr = body.insertRow();
    for (const cell of cells) {
      const td = tr.insertCell();
      const [text, cls] = Array.isArray(cell) ? cell : [cell, ""];
      td.textContent = String(text);
      if (cls) td.className = cls;
    }
  }
}

/** 單一系列的長條圖（SVG）：細長條、圓角朝上、淡格線，最高那根標數字，滑過每根顯示金額。 */
function drawBars(container, buckets) {
  container.textContent = "";
  const max = Math.max(0, ...buckets.map((b) => b.value));
  if (max === 0) {
    const empty = document.createElement("div");
    empty.className = "chart-empty";
    empty.textContent = "這段時間沒有收入記錄";
    container.append(empty);
    return;
  }
  const width = container.clientWidth || 800;
  const height = 220;
  const pad = { left: 48, right: 8, top: 18, bottom: 22 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  // 格線取整：1、2、5 × 10 的次方
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  const top = step * Math.ceil(max / step);
  const y = (v) => pad.top + plotH - (v / top) * plotH;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const el = (name, attrs, text) => {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    svg.append(node);
    return node;
  };
  for (let v = 0; v <= top; v += step) {
    el("line", { class: "grid", x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v) });
    el("text", { class: "axis", x: pad.left - 6, y: y(v) + 4, "text-anchor": "end" }, shortNumber(v));
  }
  const slot = plotW / buckets.length;
  const barW = Math.max(3, Math.min(28, slot - 2));
  const labelEvery = Math.ceil(buckets.length / Math.max(1, Math.floor(plotW / 36)));
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  let maxShown = false;
  buckets.forEach((b, i) => {
    const cx = pad.left + slot * i + slot / 2;
    if (i % labelEvery === 0) el("text", { class: "axis", x: cx, y: height - 6, "text-anchor": "middle" }, b.label);
    const hit = el("rect", { class: "hit", x: cx - slot / 2, y: pad.top, width: slot, height: plotH, tabindex: b.value ? 0 : -1 });
    if (b.value > 0) {
      const h = Math.max(2, plotH - (y(b.value) - pad.top));
      const r = Math.min(4, barW / 2, h);
      const x0 = cx - barW / 2;
      const y0 = y(b.value);
      // 上面圓角、底部貼齊基線
      el("path", { class: "bar", d: `M${x0},${y0 + h}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + barW - r}Q${x0 + barW},${y0} ${x0 + barW},${y0 + r}V${y0 + h}Z` });
      if (b.value === max && !maxShown) {
        maxShown = true;
        el("text", { class: "value", x: cx, y: y0 - 5, "text-anchor": "middle" }, shortNumber(b.value));
      }
    }
    const show = () => {
      tip.textContent = "";
      const strong = document.createElement("strong");
      strong.textContent = b.value.toLocaleString();
      const span = document.createElement("span");
      span.textContent = `${b.tip}・${b.count} 個任務`;
      tip.append(strong, span);
      tip.style.left = `${(cx / width) * 100}%`;
      tip.style.top = `${Math.max(0, y(b.value) - 8)}px`;
      tip.hidden = false;
    };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("focus", show);
    hit.addEventListener("pointerleave", () => { tip.hidden = true; });
    hit.addEventListener("blur", () => { tip.hidden = true; });
  });
  container.append(svg, tip);
}

// ---- 任務規則 ----
const rulesView = { data: null, loading: false, kind: "all", key: "" };
const STEP_KINDS = [
  ["cmd", "指令"], ["goto", "走到"], ["stay", "站定"], ["click", "點選"], ["take", "拿取"], ["store", "存倉"],
  ["farm", "定點採收"], ["harvest", "採集"], ["dig", "挖"], ["craft", "合成"], ["bonemeal", "骨粉"], ["attack", "攻擊"],
  ["fish", "釣魚"], ["breed", "繁殖"], ["face", "轉向"], ["wait", "等待"]
];
const removeSpaces = (text) => String(text).replace(/\s+/g, "");

/** 規則裡的值轉成好讀的文字：物品 id 換中文、座標加括號。 */
function valueText(value) {
  if (value === true) return "";
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((v) => typeof v === "number")) return `(${value.join(", ")})`;
    if (value.every(Array.isArray)) return value.map(valueText).join(" → ");
    return value.map(valueText).join("、");
  }
  if (typeof value === "string") return itemNames[value] ? `${itemNames[value]}` : value;
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function stepElement(step) {
  const li = document.createElement("li");
  const kind = STEP_KINDS.find(([key]) => key in step) || [Object.keys(step)[0], Object.keys(step)[0]];
  const head = document.createElement("span");
  head.className = "step-kind";
  head.textContent = kind[1];
  li.append(head, document.createTextNode(kind[0] === "wait" ? `${step.wait} 秒` : valueText(step[kind[0]])));
  const options = Object.entries(step).filter(([key]) => key !== kind[0]);
  if (options.length) {
    const opt = document.createElement("span");
    opt.className = "step-opt";
    opt.textContent = options.map(([key, value]) => (key === "wait" ? `等 ${value} 秒` : value === true ? key : `${key}: ${valueText(value)}`)).join("・");
    li.append(opt);
  }
  return li;
}

const ruleKind = (rule) => (rule.skip ? "skip" : rule.idle ? "idle" : "steps");
const KIND_TEXT = { skip: "跳過", idle: "原地等", steps: "執行步驟" };

/** 跟 BOT 一樣找第一條符合目前任務的規則（taskInfo.findTaskRule）。 */
function matchingRule(rules, task) {
  if (!task) return null;
  const haystack = removeSpaces(`${task.name}${task.target}`);
  return rules.find(({ rule }) => {
    const keywords = [].concat(rule.match);
    return keywords.length > 0 && keywords.every((k) => haystack.includes(removeSpaces(k)));
  }) || null;
}

async function loadRules() {
  if (rulesView.loading) return;
  rulesView.loading = true;
  try {
    const res = await fetch("/api/tasks");
    rulesView.data = await res.json();
    rulesView.key = "";
  } catch (err) {
    rulesView.data = { ok: false, errors: [`讀不到 tasks.js：${err.message}`], warnings: [], rules: [] };
  } finally {
    rulesView.loading = false;
  }
  renderRules();
}

function renderRules() {
  const data = rulesView.data;
  if (!data) {
    loadRules();
    return;
  }
  const rawTask = activeBot()?.status?.online ? activeBot().status.task : null;
  // 只有進行中的任務要套規則；冷卻中、還沒接任務這些不用設定
  const task = rawTask && (!rawTask.status || rawTask.status === "active") ? rawTask : null;
  const current = matchingRule(data.rules, task);
  const search = $("rules-search").value.trim().toLowerCase();
  const key = `${rulesView.kind}|${search}|${current?.index ?? ""}|${task ? `${task.name}${task.target}` : rawTask?.status === "cooldown" ? Math.ceil((rawTask.cooldownMs || 0) / 60000) : ""}|${Object.keys(itemNames).length}|${data.rules.length}`;
  if (key === rulesView.key) return; // 每秒的狀態沒改到什麼就不重畫
  rulesView.key = key;

  const cur = $("rules-current");
  cur.textContent = "";
  cur.className = `rules-current${task && !current ? " none" : ""}`;
  if (!task) {
    const idle = rawTask?.status === "cooldown"
      ? `冷卻中${rawTask.cooldownMs ? `，還要 ${Math.ceil(rawTask.cooldownMs / 60000)} 分鐘` : ""}`
      : "目前沒有進行中的任務";
    cur.textContent = `${activeBot()?.label ?? "BOT"} ${idle}。共 ${data.rules.length} 條規則`;
  } else {
    const strong = document.createElement("strong");
    strong.textContent = current ? `第 ${current.index + 1} 條（tasks.js 第 ${current.line ?? "?"} 行）・${KIND_TEXT[ruleKind(current.rule)]}` : "沒有設定";
    cur.append(document.createTextNode(`目前任務 ${task.name}／${task.target} → `), strong);
    if (!current) cur.append(document.createTextNode("（20 分鐘內沒設定會自動加到待新增區並跳過）"));
  }

  const errorBox = $("rules-errors");
  const problems = data.ok ? data.warnings : data.errors;
  errorBox.hidden = problems.length === 0;
  errorBox.className = `rules-errors${data.ok ? " warn" : ""}`;
  errorBox.textContent = "";
  for (const text of problems) {
    const div = document.createElement("div");
    div.textContent = `${data.ok ? "⚠️" : "❌ tasks.js 有錯，BOT 還在用改壞之前的規則："} ${text}`;
    errorBox.append(div);
  }

  const list = $("rules-list");
  list.textContent = "";
  const shown = data.rules.filter(({ rule, pending }) => {
    const kind = ruleKind(rule);
    if (rulesView.kind === "pending" ? !pending : rulesView.kind !== "all" && kind !== rulesView.kind) return false;
    if (!search) return true;
    const text = JSON.stringify(rule).toLowerCase();
    return text.includes(search) || valueText(rule.steps || []).toLowerCase().includes(search)
      || JSON.stringify(rule.steps || []).split(/[^a-z_]+/).some((id) => itemNames[id]?.toLowerCase().includes(search));
  });
  for (const { index, line, pending, rule } of shown) {
    const card = document.createElement("div");
    card.className = `rule${current && current.index === index ? " current" : ""}`;
    const top = document.createElement("div");
    top.className = "rule-top";
    const no = document.createElement("span");
    no.className = "rule-no";
    no.textContent = `#${index + 1}${line ? `・${line} 行` : ""}`;
    no.title = `tasks.js 第 ${line ?? "?"} 行`;
    const match = document.createElement("span");
    match.className = "rule-match";
    [].concat(rule.match).forEach((m, i) => {
      if (i > 0) {
        const and = document.createElement("span");
        and.className = "and";
        and.textContent = "＋";
        match.append(and);
      }
      match.append(document.createTextNode(m));
    });
    const kind = ruleKind(rule);
    const tags = [[KIND_TEXT[kind], kind]];
    if (rule.storeAfter) tags.push(["完成後存倉", ""]);
    if (pending) tags.push(["待新增區", "pending"]);
    if (current && current.index === index) tags.push(["目前任務用這條", "now"]);
    top.append(no, match);
    for (const [text, cls] of tags) {
      const tag = document.createElement("span");
      tag.className = `tag ${cls}`;
      tag.textContent = text;
      top.append(tag);
    }
    card.append(top);
    if (Array.isArray(rule.steps) && rule.steps.length) {
      const ol = document.createElement("ol");
      ol.className = "rule-steps";
      for (const step of rule.steps) ol.append(stepElement(step));
      card.append(ol);
    }
    list.append(card);
  }
  if (shown.length === 0) {
    const empty = document.createElement("div");
    empty.className = "chart-empty";
    empty.textContent = "沒有符合的規則";
    list.append(empty);
  }
  if (current && !search && rulesView.kind === "all") {
    list.querySelector(".rule.current")?.scrollIntoView({ block: "nearest" });
  }
}

// ---- 背包右鍵選單 ----
const ARMOR_SLOTS = new Set([5, 6, 7, 8, 45]);
const wearable = (name) => /_helmet$|_chestplate$|_leggings$|_boots$|^elytra$|_head$|^carved_pumpkin$/.test(name);

/** 這格可以做的事（跟 BOT 那邊 inventoryActions.allowedActions 同一套規則）。 */
function slotActions(item, slot) {
  const actions = [["toss", `丟掉整組（${item.count} 個）`]];
  if (item.count > 1) actions.push(["tossOne", "丟一個"]);
  if (ARMOR_SLOTS.has(slot)) return [...actions, ["unequip", "脫下，放回背包"]];
  actions.push(["hand", "拿到手上"], ["offhand", "放到副手"]);
  if (wearable(item.name)) actions.push(["wear", "穿上"]);
  if (item.food) actions.push(["use", "吃"]);
  return actions;
}

function closeSlotMenu() {
  document.querySelector(".ctx-menu")?.remove();
}

function openSlotMenu(e, slot) {
  const s = activeBot()?.status;
  const item = s?.online && s.inventory ? s.inventory.slots[slot] : null;
  closeSlotMenu();
  if (!item) return;
  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  const title = document.createElement("div");
  title.className = "ctx-title";
  title.textContent = `${itemName(item.name)} ×${item.count}`;
  menu.append(title);
  for (const [action, text] of slotActions(item, slot)) {
    const button = document.createElement("button");
    button.textContent = text;
    if (action.startsWith("toss")) button.className = "danger";
    button.addEventListener("click", async () => {
      closeSlotMenu();
      if (action === "toss" && !confirm(`丟掉 ${itemName(item.name)} ×${item.count}？丟在 BOT 腳邊，可能會被撿回來或被別人撿走。`)) return;
      try {
        await post(`/api/bots/${activeBot().id}/inventory`, { action, slot, name: item.name });
        toast(`已送出：${text}（結果看即時記錄）`);
      } catch (err) {
        toast(`沒送出：${err.message}`, true);
      }
    });
    menu.append(button);
  }
  document.body.append(menu);
  // 選單不要超出視窗
  const { innerWidth: w, innerHeight: h } = window;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, w - rect.width - 8)}px`;
  menu.style.top = `${Math.min(e.clientY, h - rect.height - 8)}px`;
}

// ---- 背包 ----
const itemName = (id) => itemNames[id] || id;

/** 沒有圖示時的文字方塊：顏色由 id 決定，同一種物品顏色固定。 */
function textIcon(id) {
  const el = document.createElement("span");
  el.className = "txt-icon";
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  el.style.background = `hsl(${hash % 360} 45% 32%)`;
  el.textContent = itemName(id).slice(0, 2);
  return el;
}

function iconElement(id) {
  if (missingIcons.has(id)) return textIcon(id);
  const img = document.createElement("img");
  img.className = "icon";
  img.alt = "";
  img.src = `/api/item-icon/${id}.png`;
  img.addEventListener("error", () => {
    missingIcons.add(id);
    img.replaceWith(textIcon(id));
  });
  return img;
}

function durabilityColor(dur) {
  return `hsl(${Math.round(dur * 120)} 80% 50%)`;
}

function slotElement(item, { selected = false, hint = "", extraClass = "", slot = null } = {}) {
  const div = document.createElement("div");
  if (slot !== null) div.dataset.slot = String(slot);
  div.className = `slot${item ? " filled" : ""}${selected ? " selected" : ""}${item?.ench ? " ench" : ""}${extraClass ? ` ${extraClass}` : ""}`;
  if (!item) {
    if (hint) {
      const span = document.createElement("span");
      span.className = "empty-hint";
      span.textContent = hint;
      div.append(span);
    }
    return div;
  }
  div.title = `${itemName(item.name)}（${item.name}）×${item.count}${item.dur !== undefined ? `\n耐久剩 ${Math.round(item.dur * 100)}%` : ""}${item.ench ? "\n有附魔" : ""}`;
  div.append(iconElement(item.name));
  if (item.count > 1) {
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = item.count;
    div.append(count);
  }
  if (item.dur !== undefined && item.dur < 1) {
    const bar = document.createElement("div");
    bar.className = "dur";
    const fill = document.createElement("i");
    fill.style.width = `${Math.max(4, item.dur * 100)}%`;
    fill.style.background = durabilityColor(item.dur);
    bar.append(fill);
    div.append(bar);
  }
  return div;
}

function renderInventory() {
  const s = activeBot()?.status;
  const inv = s?.online ? s.inventory : null;
  $("inv-empty").hidden = Boolean(inv);
  $("inv").hidden = !inv;
  if (!inv) return;
  const search = $("inv-search").value.trim().toLowerCase();
  const key = JSON.stringify(inv) + search;
  if (key === lastInventoryKey) return; // 沒變就不重畫（每秒都會收到狀態）
  lastInventoryKey = key;

  const armor = $("inv-armor");
  armor.textContent = "";
  ["頭", "身", "腿", "腳"].forEach((hint, i) => armor.append(slotElement(inv.slots[5 + i], { hint, slot: 5 + i })));
  armor.append(slotElement(inv.slots[45], { hint: "副手", extraClass: "offhand", slot: 45 }));

  const main = $("inv-main");
  main.textContent = "";
  for (let i = 9; i <= 35; i += 1) main.append(slotElement(inv.slots[i], { slot: i }));
  const hotbar = $("inv-hotbar");
  hotbar.textContent = "";
  for (let i = 36; i <= 44; i += 1) hotbar.append(slotElement(inv.slots[i], { selected: inv.selected === i - 36, hint: String(i - 35), slot: i }));

  // 合計：同一種物品加起來，數量多的在前面
  const totals = new Map();
  for (const item of inv.slots) {
    if (!item) continue;
    const t = totals.get(item.name) || { count: 0, stacks: 0 };
    t.count += item.count;
    t.stacks += 1;
    totals.set(item.name, t);
  }
  const list = $("inv-list");
  list.textContent = "";
  const rows = [...totals.entries()]
    .filter(([id]) => !search || id.includes(search) || itemName(id).toLowerCase().includes(search))
    .sort((a, b) => b[1].count - a[1].count);
  for (const [id, t] of rows) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = itemName(id);
    const idEl = document.createElement("span");
    idEl.className = "id";
    idEl.textContent = itemNames[id] ? id : "";
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = t.count.toLocaleString();
    const stacks = document.createElement("span");
    stacks.className = "stacks";
    stacks.textContent = `${t.stacks} 格`;
    li.append(iconElement(id), name, idEl, num, stacks);
    list.append(li);
  }
  const used = inv.slots.slice(9, 45).filter(Boolean).length;
  $("inv-total").textContent = `${totals.size} 種・背包用了 ${used} / 36 格`;
}

const setPill = (el, text, kind = "") => { el.textContent = text; el.className = `pill ${kind}`; };
const numberText = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString());

function renderStatus() {
  const bot = activeBot();
  if (!bot) return;
  const s = bot.status;
  const online = Boolean(s?.online);
  $("bot-name").textContent = bot.label;
  setPill($("online-pill"), online ? "在線" : bot.running ? "連線中…" : "程式未啟動", online ? "ok" : bot.running ? "warn" : "bad");
  const [modeText, modeKind] = MODE_TEXT[s?.mode] || ["—", ""];
  setPill($("mode-pill"), online ? modeText : "—", online ? modeKind : "");
  setPill($("notify-pill"), s ? `主動私訊 ${s.notify ? "開" : "關"}` : "主動私訊 —", "subtle");
  $("notify-toggle").classList.toggle("on", Boolean(s?.notify));
  $("notify-small").textContent = s ? `notify ${s.notify ? "off" : "on"}` : "notify";

  $("start-bot").disabled = bot.running;
  $("stop-bot").disabled = !bot.running;
  for (const el of document.querySelectorAll("[data-cmd], .param .btn, #notify-toggle, #cmdline .btn")) el.disabled = !online;

  const task = s?.task;
  $("task-name").textContent = task ? task.name : online ? "沒有任務" : "—";
  $("task-target").textContent = task ? task.target : "";
  const hasProgress = task && task.total;
  $("task-bar").style.width = hasProgress ? `${Math.min(100, (task.progress / task.total) * 100)}%` : "0";
  let progressText = hasProgress ? `${numberText(task.progress)} / ${numberText(task.total)}` : "";
  if (task?.cooldownMs) progressText = `冷卻中，剩 ${Math.ceil(task.cooldownMs / 60000)} 分鐘`;
  $("task-progress").textContent = progressText;

  $("emeralds").textContent = numberText(s?.emeralds);
  $("health").textContent = s?.health ?? "—";
  $("food").textContent = s?.food ?? "—";
  $("slots").textContent = s?.emptySlots ?? "—";
  $("position").textContent = s?.position ? `${Math.floor(s.position.x)}, ${Math.floor(s.position.y)}, ${Math.floor(s.position.z)}${s.dimension ? `（${s.dimension}）` : ""}` : "—";
  $("held").textContent = s?.held ?? "空手";

  const msa = bot.msa;
  $("msa").hidden = !msa;
  $("msa").querySelector("strong").textContent = `${bot.label} 需要微軟登入`;
  if (msa) {
    $("msa-link").href = msa.uri;
    $("msa-link").textContent = msa.uri;
    $("msa-code").textContent = msa.code;
  }
}

let toastTimer = null;
function toast(text, bad = false) {
  const el = $("toast");
  el.textContent = text;
  el.className = `toast${bad ? " bad" : ""}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

async function post(path, body = {}) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function sendCommand(text) {
  const bot = activeBot();
  if (!bot || !text) return;
  try {
    await post(`/api/bots/${bot.id}/command`, { text });
  } catch (err) {
    toast(`沒送出：${err.message}`, true);
  }
}

function applyBot(data) {
  const old = state.bots.get(data.id);
  state.bots.set(data.id, { ...old, ...data, logs: data.logs || old?.logs || [] });
}

function renderWarnings() {
  const el = $("warnings");
  el.textContent = "";
  for (const text of state.warnings) {
    const div = document.createElement("div");
    div.textContent = `⚠️ ${text}`;
    el.append(div);
  }
  if (state.warnings.length > 0) {
    const button = document.createElement("button");
    button.className = "btn small";
    button.textContent = "⚙ 打開設定";
    button.addEventListener("click", openSetup);
    el.append(button);
  }
  el.hidden = state.warnings.length === 0;
}

async function loadState() {
  const res = await fetch("/api/state");
  const data = await res.json();
  state.warnings = data.warnings || [];
  renderWarnings();
  // 還沒設定好：第一次打開直接跳到設定畫面
  if (data.setupNeeded && !setupView.shownOnce && !setupView.open) openSetup();
  setupView.shownOnce = true;
  state.bots.clear();
  for (const bot of data.bots) applyBot(bot);
  if (!state.bots.has(state.active)) state.active = data.bots[0]?.id ?? null;
  selectBot(state.active);
}

function connect() {
  const events = new EventSource("/api/events");
  events.onopen = () => {
    $("conn").textContent = "已連線";
    $("conn").className = "conn ok";
    loadState(); // 重新連上時把漏掉的記錄補回來
  };
  events.onerror = () => {
    $("conn").textContent = "跟控制台斷線，重新連線中…（控制台小黑窗是不是關了？）";
    $("conn").className = "conn bad";
  };
  events.onmessage = (e) => {
    const event = JSON.parse(e.data);
    if (event.type === "log") appendLog(event.bot, event.entry);
    else if (event.type === "status") {
      const bot = state.bots.get(event.bot);
      const modeChanged = bot && bot.status?.mode !== event.status.mode;
      if (bot) bot.status = event.status;
      if (modeChanged) renderTabs();
      if (event.bot === state.active) {
        renderStatus();
        renderViews();
      }
    } else if (event.type === "reload") {
      loadState(); // 設定存檔後 BOT 分頁可能換了
    } else if (event.type === "bot") {
      applyBot(event.bot);
      renderTabs();
      if (event.bot.id === state.active) renderStatus();
    }
  };
}

// ---- 設定（config.local.js） ----
const setupView = { shownOnce: false, open: false };

function setupMessage(kind, lines) {
  const el = $("setup-msg");
  el.textContent = "";
  el.className = `setup-msg ${kind}`;
  for (const text of lines) {
    const div = document.createElement("div");
    div.textContent = text;
    el.append(div);
  }
  el.hidden = lines.length === 0;
}

function syncBot2Box() {
  $("setup-bot2-box").hidden = !$("setup-bot2").checked;
}

async function openSetup() {
  try {
    const res = await fetch("/api/setup");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const form = $("setup-form");
    const host = $("setup-host");
    host.textContent = "";
    for (const name of new Set([...data.hosts, data.form.host].filter(Boolean))) host.append(new Option(name, name));
    for (const [name, value] of Object.entries(data.form)) {
      const input = form.elements[name];
      if (!input) continue;
      if (input.type === "checkbox") input.checked = Boolean(value);
      else input.value = value ?? "";
    }
    const list = $("setup-lite-dirs");
    list.textContent = "";
    for (const dir of data.litematicaDirs) list.append(new Option(dir, dir));
    $("setup-lite-hint").textContent = data.litematicaDirs.length > 0
      ? `這台電腦找到 ${data.litematicaDirs.length} 個，點輸入框可以選；投影擺在哪記在這個資料夾裡，也用來找物品的中文名稱和圖示`
      : "投影擺在哪記在這個資料夾裡；也用來找物品的中文名稱和圖示";
    $("setup-file").textContent = data.file;
    $("setup-foot-note").textContent = data.running ? "BOT 正在跑：存檔後要重開 BOT 才會用新設定" : "";
    syncBot2Box();
    if (!data.hasLocal) setupMessage("info", ["第一次使用：填好下面「一定要填」的四項按儲存，再按「啟動 BOT」就能開始。"]);
    else if (data.problems.length > 0) setupMessage("bad", data.problems);
    else setupMessage("", []);
    $("setup").hidden = false;
    setupView.open = true;
    form.elements.master.focus();
  } catch (err) {
    toast(`讀不到設定：${err.message}`, true);
  }
}

function closeSetup() {
  $("setup").hidden = true;
  setupView.open = false;
}

/** 表單 → 送給控制台的值（勾選框是 true／false，其他是文字）。 */
function readSetupForm() {
  const values = {};
  for (const input of $("setup-form").elements) {
    if (!input.name) continue;
    values[input.name] = input.type === "checkbox" ? input.checked : input.value;
  }
  return values;
}

async function saveSetup(e) {
  e.preventDefault();
  const button = $("setup-save");
  button.disabled = true;
  try {
    const res = await fetch("/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(readSetupForm()) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 400 && data.errors) {
      setupMessage("bad", ["還不能存，請修正：", ...data.errors]);
      $("setup-form").scrollTop = 0;
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const notes = [...(data.warnings || []), ...(data.problems || [])];
    if (data.restartNeeded) notes.push("BOT 正在跑：按「關閉 BOT」再「啟動 BOT」才會用新設定（改了帳號或第二個 BOT 要重開控制台）");
    if (notes.length > 0) {
      setupMessage("warn", ["已儲存。", ...notes]);
      $("setup-form").scrollTop = 0;
    } else {
      closeSetup();
      toast("設定已儲存，按「啟動 BOT」就能開始");
    }
  } catch (err) {
    setupMessage("bad", [`存檔失敗：${err.message}`]);
  } finally {
    button.disabled = false;
  }
}

$("open-setup").addEventListener("click", openSetup);
$("setup-close").addEventListener("click", closeSetup);
$("setup-cancel").addEventListener("click", closeSetup);
$("setup-form").addEventListener("submit", saveSetup);
$("setup-bot2").addEventListener("change", syncBot2Box);
$("setup-owner-same").addEventListener("click", () => {
  const form = $("setup-form");
  form.elements.signOwner.value = form.elements.botUsername.value.trim();
});
$("setup").addEventListener("mousedown", (e) => { if (e.target === $("setup")) closeSetup(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && setupView.open) closeSetup(); });

// ---- 事件 ----
document.querySelectorAll("[data-cmd]").forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.confirm && !confirm(button.dataset.confirm)) return;
    sendCommand(button.dataset.cmd);
  });
});

$("notify-toggle").addEventListener("click", () => {
  const s = activeBot()?.status;
  sendCommand(s?.notify ? "notify off" : "notify on");
});

document.querySelectorAll("form.param").forEach((form) => {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const text = form.dataset.template.replace(/\{(\d)\}/g, (_, i) => (values[i] || "").trim()).replace(/\s+/g, " ").trim();
    sendCommand(text);
    form.reset();
  });
});

$("cmdline").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("cmd-input");
  const text = input.value.trim();
  if (!text) return;
  cmdHistory.unshift(text);
  cmdHistory.length = Math.min(cmdHistory.length, 50);
  historyIndex = -1;
  sendCommand(text);
  input.value = "";
});

// 輸入框按上下鍵叫出之前打過的指令
$("cmd-input").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  historyIndex = Math.max(-1, Math.min(cmdHistory.length - 1, historyIndex + (e.key === "ArrowUp" ? 1 : -1)));
  e.target.value = historyIndex >= 0 ? cmdHistory[historyIndex] : "";
});

$("start-bot").addEventListener("click", () => post(`/api/bots/${state.active}/start`).catch((err) => toast(err.message, true)));
$("stop-bot").addEventListener("click", () => {
  if (!confirm("關閉 BOT 程式？BOT 會下線，不會自動重開。")) return;
  post(`/api/bots/${state.active}/stop`).catch((err) => toast(err.message, true));
});

$("filters").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.filter = chip.dataset.filter;
  document.querySelectorAll("#filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
  renderLog();
});

let searchTimer = null;
$("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value.trim().toLowerCase(); renderLog(); }, 200);
});

$("views").addEventListener("click", (e) => {
  const tab = e.target.closest(".view-tab");
  if (tab) selectView(tab.dataset.view);
});
$("inv-search").addEventListener("input", () => renderInventory());
$("inv").addEventListener("contextmenu", (e) => {
  const slotEl = e.target.closest(".slot[data-slot]");
  if (!slotEl) return;
  e.preventDefault();
  openSlotMenu(e, Number(slotEl.dataset.slot));
});
document.addEventListener("click", (e) => { if (!e.target.closest(".ctx-menu")) closeSlotMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSlotMenu(); });
window.addEventListener("blur", closeSlotMenu);
$("rules-search").addEventListener("input", () => renderRules());
$("rules-reload").addEventListener("click", () => loadRules());
$("rules-filter").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  rulesView.kind = chip.dataset.kind;
  document.querySelectorAll("#rules-filter .chip").forEach((c) => c.classList.toggle("active", c === chip));
  renderRules();
});
$("income-range").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  income.days = Number(chip.dataset.days);
  localStorage.setItem("panel.incomeDays", String(income.days));
  syncIncomeChips();
  loadIncome(true);
});
function syncIncomeChips() {
  document.querySelectorAll("#income-range .chip").forEach((c) => c.classList.toggle("active", Number(c.dataset.days) === income.days));
}
syncIncomeChips();
window.addEventListener("resize", () => { if (activeView === "income") loadIncome(true); });

// 取物：輸入框的建議清單列出倉庫裡有的物品，打一個字就只剩名稱（中文或英文 ID）含那個字的；
// 最近取過的排最前面（記在這個瀏覽器，最多 8 樣）
const FETCH_RECENT_KEY = "panel.fetchRecent";
const FETCH_RECENT_MAX = 8;
let storageItems = [];
let fetchItemsKey = ""; // 建議清單目前的內容；沒變就不重建（清單開著時重建，Chrome 會把它關掉）
function fetchRecent() {
  try { return JSON.parse(localStorage.getItem(FETCH_RECENT_KEY)) || []; } catch { return []; }
}
function rememberFetch(text) {
  const key = String(text || "").trim();
  if (!key) return;
  const found = storageItems.find((item) => item.zh === key || item.id === key.toLowerCase());
  const name = found ? found.zh : key;
  const list = [name, ...fetchRecent().filter((n) => n !== name)].slice(0, FETCH_RECENT_MAX);
  localStorage.setItem(FETCH_RECENT_KEY, JSON.stringify(list));
  renderFetchItems();
}
function renderFetchItems() {
  const recent = fetchRecent().map((n) => storageItems.find((item) => item.zh === n)).filter(Boolean);
  const rest = storageItems.filter((item) => !recent.includes(item));
  const option = (item, mark) => {
    const el = document.createElement("option");
    el.value = item.zh;
    el.label = mark ? `${mark} ${item.id}` : item.id;
    return el;
  };
  const key = JSON.stringify([recent.map((item) => item.id), storageItems.map((item) => item.id + item.zh)]);
  if (key === fetchItemsKey) return;
  fetchItemsKey = key;
  $("fetch-items").replaceChildren(...recent.map((item) => option(item, "🕘 最近取過")), ...rest.map((item) => option(item)));
  $("fetch-input").title = storageItems.length ? `倉庫有 ${storageItems.length} 種物品，打字縮小清單` : "倉庫還沒有物品";
}
let storageItemsLoadedAt = 0;
function loadStorageItems() {
  storageItemsLoadedAt = Date.now();
  fetch("/api/storage-items").then((res) => (res.ok ? res.json() : [])).then((list) => {
    storageItems = Array.isArray(list) ? list : [];
    renderFetchItems();
  }).catch(() => {});
}
loadStorageItems();
// 什麼時候重讀（BOT 剛存了新物品也看得到）：清單開著時換內容 Chrome 會把它關掉，所以要在打開「之前」讀好
// - 滑鼠移到輸入框上就讀（移過去到按下去通常有幾百毫秒，按下去時已經是新的）
// - 用 Tab 鍵進來、而且超過 10 秒沒讀過才讀（鍵盤進來清單不會自己打開）
// - 分頁開著、輸入框沒在用時，每分鐘在背景讀一次
const STORAGE_ITEMS_FRESH_MS = 10000;
const storageItemsStale = (ms) => Date.now() - storageItemsLoadedAt > ms;
$("fetch-input").addEventListener("pointerenter", () => { if (storageItemsStale(2000)) loadStorageItems(); });
$("fetch-input").addEventListener("focus", () => { if (storageItemsStale(STORAGE_ITEMS_FRESH_MS)) loadStorageItems(); });
setInterval(() => {
  if (document.visibilityState === "visible" && document.activeElement !== $("fetch-input")) loadStorageItems();
}, 60000);
// 送出就記進「最近取過」（用捕獲階段，在通用的送出處理清空輸入框之前讀到值）
document.addEventListener("submit", (e) => {
  if (e.target.id === "fetch-form") rememberFetch($("fetch-input").value);
}, true);

fetch("/api/item-names").then((res) => res.json()).then((names) => {
  Object.assign(itemNames, names);
  lastInventoryKey = "";
  renderViews();
}).catch(() => { /* 沒有中文名就顯示英文 id */ });

// 登入：先複製代碼，再請控制台用 Edge 無痕視窗打開網址（平常登入的微軟帳號不會被帶進去）；開不了就用一般視窗
async function loginPrivate(e) {
  if (e) e.preventDefault();
  const bot = activeBot();
  if (!bot?.msa) return;
  const copied = await navigator.clipboard.writeText(bot.msa.code).then(() => true, () => false);
  try {
    await post(`/api/bots/${bot.id}/login`);
    toast(`已用無痕視窗打開登入頁${copied ? "，代碼已複製，貼上就好" : `，代碼是 ${bot.msa.code}`}（記得登入擁有 ${bot.label} 的微軟帳號）`);
  } catch (err) {
    window.open(bot.msa.uri, "_blank", "noopener");
    toast(`沒辦法開無痕視窗（${err.message}），改用一般視窗：請確認登入的是 ${bot.label} 的微軟帳號`, true);
  }
}
$("msa-private").addEventListener("click", loginPrivate);
$("msa-link").addEventListener("click", loginPrivate);

$("msa-copy").addEventListener("click", () => {
  navigator.clipboard.writeText($("msa-code").textContent).then(() => toast("代碼已複製"));
});

// 網址加 ?view=inv 可以直接打開某個畫面；加 ?setup 直接打開設定
if (new URLSearchParams(location.search).has("setup")) { setupView.shownOnce = true; openSetup(); }
selectView(new URLSearchParams(location.search).get("view") || activeView);
connect();
