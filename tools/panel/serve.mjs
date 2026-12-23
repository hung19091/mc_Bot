// BOT 控制台（只在自己電腦上跑）：啟動 BOT 程式、在網頁上看狀態、按按鈕下指令、看即時記錄。
//   node tools/panel/serve.mjs            啟動 BOT 並打開瀏覽器（或直接雙擊根目錄的「啟動控制台.bat」）
//   node tools/panel/serve.mjs --no-open  只啟動，不開瀏覽器
// 不需要安裝任何套件。BOT 的輸出照樣印在這個小黑窗（備用），也照樣寫進 logs/日期.txt（BOT 自己寫）。
// 環境變數（測試用）：PANEL_PORT 連接埠、PANEL_BOT_SCRIPT 換成別的 BOT 程式、PANEL_NO_AUTOSTART=1 不自動啟動 BOT。
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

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

/** 第一階段只有一個 BOT（config.js 的帳號）；第二階段會改成從設定讀多個。 */
function loadBotList() {
  let username = "BOT";
  try {
    username = require(join(ROOT, "config.js")).BOT_OPTIONS.username;
  } catch {
    // config.js 讀不到就用預設名稱，BOT 程式自己會報錯
  }
  return [{ id: "main", label: username, script: process.env.PANEL_BOT_SCRIPT || join(ROOT, "index.js") }];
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

const timeText = (date = new Date()) => date.toTimeString().slice(0, 8);

const clients = new Set(); // 開著的網頁（SSE 連線）

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(data);
}

const bots = new Map(loadBotList().map((spec) => [spec.id, {
  ...spec, child: null, status: null, msa: null, logs: [], wantRunning: false, restartTimer: null
}]));

function addLog(bot, text, stream = "out") {
  const entry = { t: timeText(), text, stream };
  bot.logs.push(entry);
  if (bot.logs.length > PANEL.logKeep) bot.logs.splice(0, bot.logs.length - PANEL.logKeep);
  broadcast({ type: "log", bot: bot.id, entry });
}

/** 控制台自己的訊息：印在小黑窗，也進網頁記錄。 */
function panelLog(bot, text) {
  process.stdout.write(`${text}\n`);
  addLog(bot, text, "panel");
}

function publicBot(bot, logLimit = 0) {
  return {
    id: bot.id, label: bot.label, running: Boolean(bot.child), status: bot.status, msa: bot.msa,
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
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, MC_BOT_PANEL: "1" }, windowsHide: true
  });
  bot.child = child;
  bot.status = null;
  for (const [stream, name] of [[child.stdout, "out"], [child.stderr, "err"]]) {
    stream.setEncoding("utf8");
    const splitter = createLineSplitter((line) => {
      (name === "err" ? process.stderr : process.stdout).write(`${line}\n`); // 小黑窗備用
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
    if (req.method === "GET" && path === "/api/state") {
      return send(200, { bots: [...bots.values()].map((bot) => publicBot(bot, PANEL.logSendOnOpen)) });
    }
    if (req.method === "GET" && path === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    const action = /^\/api\/bots\/([\w-]+)\/(start|stop|command)$/.exec(path);
    if (req.method === "POST" && action) {
      // 只收 JSON：別的網站用表單偷送的請求不會是 application/json
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(415, { error: "要用 JSON" });
      const bot = bots.get(action[1]);
      if (!bot) return send(404, { error: "沒有這個 BOT" });
      if (action[2] === "start") return send(200, { ok: true, started: startBot(bot) });
      if (action[2] === "stop") return send(200, { ok: true, stopped: stopBot(bot) });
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
  if (!process.env.PANEL_NO_AUTOSTART) for (const bot of bots.values()) startBot(bot);
  if (!process.argv.includes("--no-open")) {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  }
});
