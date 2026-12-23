// 控制台網頁：從 /api/events 收即時記錄和狀態，按鈕和輸入框送 /api/bots/:id/command。
const MODE_TEXT = { mining: ["挖土中", "accent"], task: ["任務模式", "accent"], build: ["建築中", "accent"], retreat: ["受傷撤退中", "warn"], idle: ["待命", ""] };
const LOG_KEEP = 3000;

const state = { bots: new Map(), active: localStorage.getItem("panel.active") || null, filter: "all", search: "", warnings: [] };
const TAB_MODE = { mining: "挖土", task: "任務", build: "建築", retreat: "撤退", idle: "待命" };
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

function slotElement(item, { selected = false, hint = "", extraClass = "" } = {}) {
  const div = document.createElement("div");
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
  ["頭", "身", "腿", "腳"].forEach((hint, i) => armor.append(slotElement(inv.slots[5 + i], { hint })));
  armor.append(slotElement(inv.slots[45], { hint: "副手", extraClass: "offhand" }));

  const main = $("inv-main");
  main.textContent = "";
  for (let i = 9; i <= 35; i += 1) main.append(slotElement(inv.slots[i]));
  const hotbar = $("inv-hotbar");
  hotbar.textContent = "";
  for (let i = 36; i <= 44; i += 1) hotbar.append(slotElement(inv.slots[i], { selected: inv.selected === i - 36, hint: String(i - 35) }));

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
  el.hidden = state.warnings.length === 0;
}

async function loadState() {
  const res = await fetch("/api/state");
  const data = await res.json();
  state.warnings = data.warnings || [];
  renderWarnings();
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
    } else if (event.type === "bot") {
      applyBot(event.bot);
      renderTabs();
      if (event.bot.id === state.active) renderStatus();
    }
  };
}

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
  document.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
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

fetch("/api/item-names").then((res) => res.json()).then((names) => {
  Object.assign(itemNames, names);
  lastInventoryKey = "";
  renderViews();
}).catch(() => { /* 沒有中文名就顯示英文 id */ });

$("msa-copy").addEventListener("click", () => {
  navigator.clipboard.writeText($("msa-code").textContent).then(() => toast("代碼已複製"));
});

// 網址加 ?view=inv 可以直接打開某個畫面
selectView(new URLSearchParams(location.search).get("view") || activeView);
connect();
