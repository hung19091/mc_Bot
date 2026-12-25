// BOT 控制台（只在自己電腦上跑）：啟動 BOT 程式、在網頁上看狀態、按按鈕下指令、看即時記錄。
//   node tools/panel/serve.mjs            啟動 BOT 並打開瀏覽器（或直接雙擊根目錄的「啟動控制台.bat」）
//   node tools/panel/serve.mjs --no-open  只啟動，不開瀏覽器
// 不需要安裝任何套件。BOT 的輸出照樣印在這個小黑窗（備用），也照樣寫進 logs/日期.txt（BOT 自己寫）。
// 要開哪些 BOT 寫在 config.local.js 的 BOTS（最多兩個，每個一個分頁）。還沒設定好時網頁會跳出「⚙ 設定」畫面（setup.mjs），存檔就寫進 config.local.js。
// 環境變數（測試用）：PANEL_PORT 連接埠、PANEL_BOT_SCRIPT 換成別的 BOT 程式、PANEL_BOTS_FILE 換成別的 BOT 清單檔、
// PANEL_NO_AUTOSTART=1 不自動啟動 BOT。
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { resolveBotList } from "./botList.mjs";
import { findGameAssets, loadItemNames, openZip, createIconReader } from "./gameAssets.mjs";
import { readIncome, firstLogDate } from "./income.mjs";
import { readTaskList } from "./taskList.mjs";
import { formFromConfig, validateSetup, mergeLocal, renderLocalConfig, writeLocalConfig, findLitematicaDirs, HOSTS } from "./setup.mjs";

const PANEL_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(PANEL_DIR, "..", "..");
const WEB = join(PANEL_DIR, "web");
const require = createRequire(import.meta.url);

const PANEL = {
  port: Number(process.env.PANEL_PORT) || 8790,
  logKeep: 3000,          // 每個 BOT 在記憶體留幾行記錄（網頁打開時先送最近的）
  logSendOnOpen: 800,     // 網頁剛打開時先送幾行
  restartDelayMs: 10000,  // BOT 程式意外結束（崩潰）多久後自動重開；按「關閉 BOT」的不會重開
  maxCommandLength: 200
};

const STATIC = { "/": ["index.html", "text/html"], "/style.css": ["style.css", "text/css"], "/app.js": ["app.js", "text/javascript"] };

const warnings = []; // 設定沒填、BOTS 寫錯的地方，網頁上方也會顯示
let setupNeeded = false; // 還沒設定好：網頁打開時直接跳到設定畫面
const CONFIG_FILE = join(ROOT, "config.js");

/** 重新讀 config.js 和 config.local.js（設定畫面存檔後）。 */
function reloadConfig() {
  const { localConfigPath } = require(join(ROOT, "src", "core", "configLoader.js"));
  const stale = [CONFIG_FILE, localConfigPath()].map((file) => file.toLowerCase()); // Windows 磁碟代號大小寫可能不同
  for (const key of Object.keys(require.cache)) if (stale.includes(key.toLowerCase())) delete require.cache[key];
  return require(CONFIG_FILE);
}

/** 背包畫面的物品中文名稱和圖示，讀自己電腦上的遊戲檔；找不到就顯示英文 id。 */
function loadGameAssets() {
  let litematicaDir;
  try {
    litematicaDir = require(CONFIG_FILE).BUILD?.LITEMATICA_CONFIG_DIR;
  } catch {
    litematicaDir = undefined;
  }
  try {
    const found = process.env.PANEL_NO_GAME_ASSETS ? { langFile: null, clientJar: null } : findGameAssets({ litematicaDir, appData: process.env.APPDATA });
    // 沒裝遊戲（例如掛機用的筆電）：用從 Mojang 下載到 cache/ 的語言檔（沒有就在背景下載，下載完重讀）
    if (!found.langFile && !process.env.PANEL_NO_GAME_ASSETS) {
      const { cachedLangFile, downloadLangFile } = require(join(ROOT, "src", "core", "langCache.js"));
      found.langFile = cachedLangFile();
      if (!found.langFile) {
        downloadLangFile(require(CONFIG_FILE).BOT_OPTIONS?.version)
          .then(() => { gameAssets = loadGameAssets(); console.log("✅ [控制台] 已下載物品中文名稱"); })
          .catch((err) => console.log(`⚠️ [控制台] 下載物品中文名稱失敗：${err.message}`));
      }
    }
    const names = loadItemNames(found.langFile);
    const icon = createIconReader(found.clientJar ? openZip(found.clientJar) : null);
    if (!found.langFile || !found.clientJar) console.log(`ℹ️ [控制台] 找不到遊戲的${found.langFile ? "" : "中文語言檔"}${!found.langFile && !found.clientJar ? "和" : ""}${found.clientJar ? "" : "圖示"}，背包畫面改顯示英文 id`);
    return { names, icon };
  } catch (err) {
    console.log(`⚠️ [控制台] 讀遊戲檔失敗（${err.message}），背包畫面改顯示英文 id`);
    return { names: {}, icon: () => null };
  }
}
let gameAssets = loadGameAssets();

/** 讀要開哪些 BOT（config.js／config.local.js 的 BOTS，最多兩個）。寫錯的略過並提醒；一個都不對就用 BOT_OPTIONS 的帳號開一個。 */
function loadBotList() {
  let defaultUsername = "BOT";
  let entries;
  warnings.length = 0;
  try {
    const config = require(CONFIG_FILE);
    defaultUsername = config.BOT_OPTIONS.username || "BOT";
    entries = config.BOTS;
    warnings.push(...(config.CONFIG_PROBLEMS || [])); // 還沒設定好的地方，網頁上方也會顯示
    setupNeeded = (config.CONFIG_PROBLEMS || []).length > 0;
  } catch (err) {
    // config.js 讀不到就用預設名稱，BOT 程式自己會報錯
    warnings.push(`config.js 讀不出來（${err.message}），先開一個 BOT`);
  }
  if (process.env.PANEL_BOTS_FILE) entries = require(process.env.PANEL_BOTS_FILE); // 測試用：換成別的 BOT 清單
  const script = process.env.PANEL_BOT_SCRIPT || join(ROOT, "index.js");
  let { bots, errors } = resolveBotList(entries, { defaultUsername, root: ROOT, script });
  warnings.push(...errors);
  if (bots.length === 0) ({ bots } = resolveBotList(undefined, { defaultUsername, root: ROOT, script }));
  // 還沒填 BOT 帳號：不自動啟動用預設名稱的 BOT（登入一定失敗），等填好 config.local.js 再按啟動
  for (const bot of bots) if (bot.username === "BOT") bot.autoStart = false;
  for (const text of warnings) console.log(`⚠️ [控制台] ${text}`);
  return bots;
}

/** 把一段段輸出湊成一整行一整行。 */
function createLineSplitter(onLine) {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) onLine(line);
    },
    flush() {
      if (pending) onLine(pending);
      pending = "";
    }
  };
}

// 微軟登入網址只接受這種樣子（要交給 cmd 的 start 打開，不能有 & 之類的符號）
const LOGIN_URL_PATTERN = /^https:\/\/(?:www\.)?microsoft\.com\/[A-Za-z0-9/._-]*$/;

/**
 * 用 Edge 的 InPrivate（無痕）視窗打開這個 BOT 的微軟登入網址：瀏覽器平常登入的微軟帳號不會被自動帶進去，
 * 才不會登入成別的帳號（例如只有基岩版的那個）。網址只用 BOT 自己收到的，網頁不能指定。
 * @returns {string|null} 錯誤原因
 */
function openLoginPrivate(bot) {
  const uri = bot.msa && bot.msa.uri;
  if (!uri) return "這個 BOT 現在不需要登入";
  if (!LOGIN_URL_PATTERN.test(uri)) return `登入網址不是預期的樣子，請手動打開：${uri}`;
  panelLog(bot, `🔑 [控制台] 用 Edge 無痕視窗打開登入網址：${uri}`);
  if (process.env.PANEL_NO_BROWSER) return null; // 測試用：不真的開瀏覽器
  spawn("cmd", ["/c", "start", "", "msedge", "--inprivate", uri], { detached: true, stdio: "ignore" }).unref();
  return null;
}

const timeText = (date = new Date()) => date.toTimeString().slice(0, 8);

const clients = new Set(); // 開著的網頁（SSE 連線）

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}

const newBot = (spec) => ({ ...spec, child: null, status: null, msa: null, logs: [], wantRunning: false, restartTimer: null });
const bots = new Map(loadBotList().map((spec) => [spec.id, newBot(spec)]));

/**
 * 倉庫裡有的物品（分類倉儲的倉儲清單 storage-map.json），取物下拉選單用：[{ id, zh }]。
 * 每次重讀，BOT 剛存了新物品重新整理就看得到。沒有清單回傳空陣列。
 */
function readStorageItems() {
  try {
    const config = require(CONFIG_FILE);
    const file = join(ROOT, (config.SORT && config.SORT.MAP_FILE) || "storage-map.json");
    if (!existsSync(file)) return [];
    const data = JSON.parse(readFileSync(file, "utf8"));
    return Object.entries(data.items || {})
      .map(([id, entry]) => ({ id, zh: entry.zh || gameAssets.names[id] || id }))
      .sort((a, b) => a.zh.localeCompare(b.zh, "zh-Hant"));
  } catch (err) {
    return [];
  }
}

/** 設定畫面要的資料：表單的值、還沒設定好的地方、這台電腦找得到的 Litematica 資料夾。 */
function readSetup() {
  const config = require(CONFIG_FILE);
  const { loadLocalConfig, localConfigPath } = require(join(ROOT, "src", "core", "configLoader.js"));
  const file = localConfigPath();
  const local = loadLocalConfig(file);
  const form = formFromConfig(config.DEFAULTS || {}, local);
  return {
    form, file, hasLocal: Boolean(local), problems: config.CONFIG_PROBLEMS || [], hosts: HOSTS,
    litematicaDirs: findLitematicaDirs({ appData: process.env.APPDATA, userProfile: process.env.USERPROFILE, current: form.litematicaDir }),
    running: [...bots.values()].some((bot) => bot.child)
  };
}

/**
 * 設定畫面按「儲存」：檢查 → 蓋到原本的 config.local.js（表單沒有的欄位照舊）→ 存檔 → 重讀設定。
 * BOT 都沒在跑的話，分頁照新的 BOTS 重建；有在跑的要重開 BOT（帳號、分頁要重開控制台）才會用新設定。
 */
function saveSetup(form) {
  const { loadLocalConfig, localConfigPath } = require(join(ROOT, "src", "core", "configLoader.js"));
  const file = localConfigPath();
  const local = loadLocalConfig(file);
  const { errors, warnings: notes, values } = validateSetup(form, local);
  if (errors.length > 0) return { ok: false, errors };
  writeLocalConfig(file, renderLocalConfig(mergeLocal(local, values)));
  reloadConfig();
  const specs = loadBotList();
  const running = [...bots.values()].some((bot) => bot.child);
  if (!running) {
    for (const bot of bots.values()) clearTimeout(bot.restartTimer);
    bots.clear();
    for (const spec of specs) bots.set(spec.id, newBot(spec));
  }
  gameAssets = loadGameAssets(); // Litematica 資料夾可能換了，物品圖示跟著重找
  console.log(`🖥️ [控制台] 設定已存到 ${file}${existsSync(`${file}.bak`) ? "（舊檔備份在 config.local.js.bak）" : ""}`);
  broadcast({ type: "reload" });
  return { ok: true, warnings: notes, problems: [...warnings], restartNeeded: running };
}

/** 開兩個 BOT 時，小黑窗每行前面加帳號名稱，分得出是誰的。 */
const consolePrefix = (bot) => (bots.size > 1 ? `[${bot.label}] ` : "");

function addLog(bot, text, stream = "out") {
  const entry = { t: timeText(), text, stream };
  bot.logs.push(entry);
  if (bot.logs.length > PANEL.logKeep) bot.logs.splice(0, bot.logs.length - PANEL.logKeep);
  broadcast({ type: "log", bot: bot.id, entry });
}

/** 控制台自己的訊息：印在小黑窗，也進網頁記錄。 */
function panelLog(bot, text) {
  process.stdout.write(`${consolePrefix(bot)}${text}\n`);
  addLog(bot, text, "panel");
}

function publicBot(bot, logLimit = 0) {
  return {
    id: bot.id, label: bot.label, running: Boolean(bot.child), status: bot.status, msa: bot.msa, autoStart: bot.autoStart,
    logs: logLimit ? bot.logs.slice(-logLimit) : undefined
  };
}

const sendState = (bot) => broadcast({ type: "bot", bot: publicBot(bot) });

function startBot(bot) {
  clearTimeout(bot.restartTimer);
  bot.wantRunning = true;
  if (bot.child) return false;
  panelLog(bot, `🖥️ [控制台] 啟動 ${bot.label}...`);
  const child = spawn(process.execPath, [bot.script], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    // 帳號和記錄檔資料夾交給 BOT 程式（index.js、logFile.js 會讀），其他設定照 config.js
    env: { ...process.env, MC_BOT_PANEL: "1", MC_BOT_USERNAME: bot.username, ...(bot.logDir ? { MC_BOT_LOG_DIR: bot.logDir } : {}), ...(bot.retreatOnDamage === null ? {} : { MC_BOT_RETREAT_ON_DAMAGE: bot.retreatOnDamage ? "1" : "0" }) },
    windowsHide: true
  });
  bot.child = child;
  bot.status = null;
  for (const [stream, name] of [[child.stdout, "out"], [child.stderr, "err"]]) {
    stream.setEncoding("utf8");
    const splitter = createLineSplitter((line) => {
      (name === "err" ? process.stderr : process.stdout).write(`${consolePrefix(bot)}${line}\n`); // 小黑窗備用
      addLog(bot, line, name);
    });
    stream.on("data", (chunk) => splitter.push(chunk));
    stream.on("end", () => splitter.flush());
  }
  child.on("message", (message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "status") {
      const wasOnline = bot.status?.online;
      bot.status = message.status;
      if (message.status.online) bot.msa = null; // 登入成功，代碼用不到了
      if (wasOnline !== message.status.online) sendState(bot);
      broadcast({ type: "status", bot: bot.id, status: bot.status });
    } else if (message.type === "msa") {
      bot.msa = { uri: message.uri, code: message.code, at: Date.now() };
      sendState(bot);
    }
  });
  child.on("exit", (code, signal) => {
    bot.child = null;
    bot.status = null;
    panelLog(bot, `🖥️ [控制台] ${bot.label} 的程式結束（代碼 ${code ?? signal}）`);
    if (bot.wantRunning) {
      panelLog(bot, `🖥️ [控制台] 不是按「關閉 BOT」結束的，${PANEL.restartDelayMs / 1000} 秒後自動重開`);
      bot.restartTimer = setTimeout(() => startBot(bot), PANEL.restartDelayMs);
    }
    sendState(bot);
  });
  sendState(bot);
  return true;
}

function stopBot(bot) {
  bot.wantRunning = false;
  clearTimeout(bot.restartTimer);
  if (!bot.child) return false;
  panelLog(bot, `🖥️ [控制台] 關閉 ${bot.label}...`);
  bot.child.kill();
  return true;
}

function sendCommand(bot, text) {
  if (!bot.child || !bot.child.connected) return "BOT 程式沒在跑，先按「啟動 BOT」";
  bot.child.send({ type: "command", text });
  return null;
}

const INVENTORY_ACTIONS = new Set(["toss", "tossOne", "hand", "offhand", "wear", "unequip", "use"]);

/** 背包畫面右鍵選單的動作，交給 BOT 程式做（BOT 那邊會再檢查一次那格是不是這個物品）。 */
function sendInventoryAction(bot, { action, slot, name }) {
  if (!INVENTORY_ACTIONS.has(action)) return "不認得的背包動作";
  if (!Number.isInteger(slot) || slot < 5 || slot > 45) return "格子編號不對";
  if (name !== undefined && !/^[a-z0-9_]{1,64}$/.test(String(name))) return "物品名稱不對";
  if (!bot.child || !bot.child.connected) return "BOT 程式沒在跑，先按「啟動 BOT」";
  bot.child.send({ type: "inventory", action, slot, name });
  return null;
}

async function readBody(req) {
  let s = "";
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 10_000) throw new Error("內容太大");
  }
  return JSON.parse(s || "{}");
}

const server = createServer(async (req, res) => {
  const send = (status, body, type = "application/json") => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
  };
  try {
    // 只接受直接連本機的請求（擋掉其他網站透過網域指向 127.0.0.1 的手法）
    if (![`127.0.0.1:${PANEL.port}`, `localhost:${PANEL.port}`].includes(req.headers.host)) return send(403, { error: "forbidden" });
    const path = new URL(req.url, `http://127.0.0.1:${PANEL.port}`).pathname;

    if (req.method === "GET" && STATIC[path]) {
      const [file, type] = STATIC[path];
      return send(200, await readFile(join(WEB, file), "utf8"), type);
    }
    if (req.method === "GET" && path === "/api/item-names") {
      return send(200, gameAssets.names);
    }
    const iconPath = /^\/api\/item-icon\/([a-z0-9_]+)\.png$/.exec(path);
    if (req.method === "GET" && iconPath) {
      const png = gameAssets.icon(iconPath[1]);
      if (!png) return send(404, { error: "沒有圖示" });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=86400" });
      return res.end(png);
    }
    const income = /^\/api\/bots\/([\w-]+)\/income$/.exec(path);
    if (req.method === "GET" && income) {
      const bot = bots.get(income[1]);
      if (!bot) return send(404, { error: "沒有這個 BOT" });
      const days = Math.min(90, Math.max(1, Number(new URL(req.url, "http://x").searchParams.get("days")) || 7));
      const dir = bot.logDir || join(ROOT, "logs");
      return send(200, { ...readIncome(dir, days), firstDate: firstLogDate(dir) });
    }
    if (req.method === "GET" && path === "/api/storage-items") {
      return send(200, readStorageItems());
    }
    if (req.method === "GET" && path === "/api/tasks") {
      // 每次都重讀 tasks.js（跟 BOT 一樣的檢查），存檔後重新整理就看得到
      return send(200, readTaskList(require(join(ROOT, "src", "task", "taskRules.js"))));
    }
    if (req.method === "GET" && path === "/api/state") {
      return send(200, { warnings, setupNeeded, bots: [...bots.values()].map((bot) => publicBot(bot, PANEL.logSendOnOpen)) });
    }
    if (req.method === "GET" && path === "/api/setup") {
      return send(200, readSetup());
    }
    if (req.method === "POST" && path === "/api/setup") {
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(415, { error: "要用 JSON" });
      const result = saveSetup(await readBody(req));
      return send(result.ok ? 200 : 400, result);
    }
    if (req.method === "GET" && path === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    const action = /^\/api\/bots\/([\w-]+)\/(start|stop|command|login|inventory)$/.exec(path);
    if (req.method === "POST" && action) {
      // 只收 JSON：別的網站用表單偷送的請求不會是 application/json
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(415, { error: "要用 JSON" });
      const bot = bots.get(action[1]);
      if (!bot) return send(404, { error: "沒有這個 BOT" });
      if (action[2] === "start") return send(200, { ok: true, started: startBot(bot) });
      if (action[2] === "stop") return send(200, { ok: true, stopped: stopBot(bot) });
      if (action[2] === "login") {
        const error = openLoginPrivate(bot);
        return error ? send(409, { error }) : send(200, { ok: true });
      }
      if (action[2] === "inventory") {
        const body = await readBody(req);
        const error = sendInventoryAction(bot, body);
        return error ? send(400, { error }) : send(200, { ok: true });
      }
      const { text } = await readBody(req);
      const command = String(text || "").trim();
      if (!command) return send(400, { error: "指令是空的" });
      if (command.length > PANEL.maxCommandLength) return send(400, { error: "指令太長" });
      const error = sendCommand(bot, command);
      return error ? send(409, { error }) : send(200, { ok: true });
    }
    send(404, { error: "not found" });
  } catch (err) {
    send(500, { error: err.message });
  }
});

// 每 20 秒送一次空白，避免瀏覽器或防毒軟體把很久沒動的連線切掉
setInterval(() => { for (const res of clients) res.write(": ping\n\n"); }, 20000).unref();

function shutdown() {
  for (const bot of bots.values()) {
    bot.wantRunning = false;
    if (bot.child) bot.child.kill();
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ [控制台] 連接埠 ${PANEL.port} 已經被用了：控制台可能已經開著（直接打開 http://127.0.0.1:${PANEL.port}/）`);
  } else {
    console.error("❌ [控制台] 啟動失敗：", err);
  }
  process.exit(1);
});

server.listen(PANEL.port, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${PANEL.port}/`;
  console.log(`🖥️ [控制台] 已啟動：${url}（關閉這個視窗，BOT 也會一起下線）`);
  if (!process.env.PANEL_NO_AUTOSTART) {
    for (const bot of bots.values()) {
      if (bot.autoStart) startBot(bot);
      else panelLog(bot, `🖥️ [控制台] ${bot.label} 設定成不自動啟動（BOTS 設定 autoStart: false），要用時到分頁按「啟動 BOT」`);
    }
  }
  if (!process.argv.includes("--no-open")) {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  }
});
