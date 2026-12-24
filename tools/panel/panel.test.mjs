// 控制台整合測試：實際啟動 serve.mjs（換成假 BOT、隨機連接埠），走一遍網頁會用到的 API。
import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 18790 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // 伺服器還沒好
    }
    await sleep(50);
  }
  throw new Error("等太久");
}

const getAll = async (base = BASE) => (await fetch(`${base}/api/state`)).json();
const getState = async () => (await getAll()).bots[0];

function startPanel(t, port, botsFile, extraEnv = {}) {
  const server = spawn(process.execPath, [join(HERE, "serve.mjs"), "--no-open"], {
    env: { ...process.env, PANEL_PORT: String(port), PANEL_BOT_SCRIPT: join(HERE, "fixtures", "fakeBot.js"), PANEL_BOTS_FILE: join(HERE, "fixtures", botsFile), ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const out = { text: "" };
  server.stdout.on("data", (d) => { out.text += d; });
  server.stderr.on("data", (d) => { out.text += d; });
  t.after(() => server.kill());
  return out;
}
const post = (path, body = {}, headers = { "content-type": "application/json" }) =>
  fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

test("控制台：自動啟動 BOT、收狀態和登入代碼、送指令、擋掉不安全的請求、關閉 BOT", async (t) => {
  const out = startPanel(t, PORT, "oneBot.js");

  // 網頁
  const page = await waitFor(async () => (await fetch(`${BASE}/`)).text());
  assert.match(page, /mc_Bot 控制台/);

  // 自動啟動 BOT，收到狀態；登入成功後代碼清掉
  const bot = await waitFor(async () => { const b = await getState(); return b.status?.online && b; });
  assert.strictEqual(bot.running, true);
  assert.strictEqual(bot.status.username, "FAKE_ONE"); // 帳號由控制台交給 BOT 程式
  assert.strictEqual(bot.msa, null);
  assert.ok(bot.logs.some((entry) => entry.text === "假 BOT 啟動，記錄資料夾：預設")); // 第一個 BOT 照舊寫 logs/

  // 送指令 → BOT 收到，記錄回到網頁
  assert.strictEqual((await post(`/api/bots/main/command`, { text: "go" })).status, 200);
  await waitFor(async () => (await getState()).logs.some((entry) => entry.text === "收到指令：go"));
  assert.match(out.text, /收到指令：go/); // 小黑窗也印
  assert.doesNotMatch(out.text, /\[FAKE_ONE\] /); // 只有一個 BOT 時不加帳號前綴

  // 安全檢查：不是 JSON、Host 不對、空指令
  assert.strictEqual((await post(`/api/bots/main/command`, { text: "go" }, { "content-type": "text/plain" })).status, 415);
  // fetch 不能改 Host，用 http.request 模擬「別的網站把網域指到 127.0.0.1」
  const evil = await new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: PORT, path: "/api/state", headers: { host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode); })
      .on("error", reject).end();
  });
  assert.strictEqual(evil, 403);
  assert.strictEqual((await post(`/api/bots/main/command`, { text: "  " })).status, 400);
  assert.strictEqual((await post(`/api/bots/nobody/command`, { text: "go" })).status, 404);
  assert.strictEqual((await post(`/api/bots/main/login`)).status, 409); // 已經登入了，不用開登入頁
  // 背包右鍵選單：動作和格子要對才轉給 BOT
  assert.strictEqual((await post(`/api/bots/main/inventory`, { action: "toss", slot: 9, name: "dirt" })).status, 200);
  assert.strictEqual((await post(`/api/bots/main/inventory`, { action: "explode", slot: 9 })).status, 400);
  assert.strictEqual((await post(`/api/bots/main/inventory`, { action: "toss", slot: 99 })).status, 400);

  // 關閉 BOT：程式結束，不會自動重開；再送指令會被拒絕
  assert.strictEqual((await post(`/api/bots/main/stop`)).status, 200);
  await waitFor(async () => !(await getState()).running);
  await sleep(300);
  assert.strictEqual((await getState()).running, false);
  assert.strictEqual((await post(`/api/bots/main/command`, { text: "go" })).status, 409);

  // 再啟動
  await post(`/api/bots/main/start`);
  await waitFor(async () => (await getState()).status?.online);
});

test("控制台：兩個 BOT 各一個分頁；超過兩個略過並提醒；不自動啟動的要按啟動；第二個用自己的帳號和記錄資料夾", async (t) => {
  const port = PORT + 1;
  const base = `http://127.0.0.1:${port}`;
  const out = startPanel(t, port, "twoBots.js");
  const state = await waitFor(async () => { const s = await getAll(base); return s.bots[0].status?.online && s; });
  assert.deepStrictEqual(state.bots.map((b) => b.id), ["main", "bot2"]);
  assert.ok(state.warnings.some((w) => w.includes("最多同時開 2 個")));
  assert.strictEqual(state.bots[1].running, false);                     // autoStart: false

  await fetch(`${base}/api/bots/bot2/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const second = await waitFor(async () => { const b = (await getAll(base)).bots[1]; return b.status?.online && b; });
  assert.strictEqual(second.status.username, "FAKE_TWO");
  assert.ok(second.logs.some((e) => /記錄資料夾：.*logs[\\/]FAKE_TWO$/.test(e.text)));

  // 指令只送到指定的 BOT；小黑窗每行前面有帳號，分得出是誰
  await fetch(`${base}/api/bots/bot2/command`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "storage" }) });
  await waitFor(async () => (await getAll(base)).bots[1].logs.some((e) => e.text === "收到指令：storage"));
  assert.ok(!(await getAll(base)).bots[0].logs.some((e) => e.text === "收到指令：storage"));
  assert.match(out.text, /\[FAKE_TWO\] 收到指令：storage/);
});

test("控制台：等微軟登入時，按鈕請控制台用 Edge 無痕視窗打開 BOT 收到的登入網址", async (t) => {
  const port = PORT + 2;
  const base = `http://127.0.0.1:${port}`;
  const out = startPanel(t, port, "loginBot.js", { PANEL_NO_BROWSER: "1" });
  const bot = await waitFor(async () => { const b = (await getAll(base)).bots[0]; return b.msa && b; });
  assert.strictEqual(bot.msa.code, "ABCD1234");
  const res = await fetch(`${base}/api/bots/main/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.strictEqual(res.status, 200);
  await waitFor(() => out.text.includes("用 Edge 無痕視窗打開登入網址：https://microsoft.com/link"));
});

test("控制台：還沒設定時打開設定畫面，填錯擋下、填好寫出 config.local.js，分頁照新的 BOTS 重建", async (t) => {
  const port = PORT + 3;
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(join(tmpdir(), "mcbot-panel-setup-"));
  const localFile = join(dir, "config.local.js");
  const { PANEL_BOTS_FILE, ...env } = process.env; // 不給 BOT 清單檔：照 config 的 BOTS
  const server = spawn(process.execPath, [join(HERE, "serve.mjs"), "--no-open"], {
    env: { ...env, PANEL_PORT: String(port), PANEL_BOT_SCRIPT: join(HERE, "fixtures", "fakeBot.js"), PANEL_NO_GAME_ASSETS: "1", MC_BOT_CONFIG_LOCAL: localFile },
    stdio: "ignore"
  });
  t.after(() => server.kill());
  const json = (path, body, type = "application/json") =>
    fetch(`${base}${path}`, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });

  const first = await waitFor(() => getAll(base));
  assert.strictEqual(first.setupNeeded, true);
  assert.ok(first.warnings.some((w) => w.includes("找不到 config.local.js")));
  assert.strictEqual(first.bots[0].label, "BOT");
  assert.strictEqual(first.bots[0].autoStart, false); // 沒帳號不自動啟動
  const setup = await (await fetch(`${base}/api/setup`)).json();
  assert.strictEqual(setup.hasLocal, false);
  assert.strictEqual(setup.form.master, "");
  assert.ok(setup.hosts.includes("mcfallout.net"));

  const form = { ...setup.form, master: "Steve_01", botUsername: "MyBot_01", base: "/warp base", signOwner: "MyBot_01" };
  assert.strictEqual((await json("/api/setup", form, "text/plain")).status, 415); // 只收 JSON
  const bad = await json("/api/setup", { ...form, base: "warp base" });
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual((await bad.json()).errors, ["回基地的指令要是 / 開頭，例如 /warp 某處"]);
  assert.strictEqual(existsSync(localFile), false);

  const saved = await json("/api/setup", { ...form, bot2Enabled: true, bot2Username: "MyBot_02" });
  assert.strictEqual(saved.status, 200);
  assert.deepStrictEqual((await saved.json()).problems, []);
  assert.match(readFileSync(localFile, "utf8"), /MY_MASTER_ID: 'Steve_01'/);
  const after = await getAll(base);
  assert.strictEqual(after.setupNeeded, false);
  assert.deepStrictEqual(after.bots.map((b) => b.label), ["MyBot_01", "MyBot_02"]);

  assert.strictEqual((await json("/api/setup", { ...form, base: "/warp base2" })).status, 200);
  assert.ok(existsSync(`${localFile}.bak`));
  assert.deepStrictEqual((await getAll(base)).bots.map((b) => b.label), ["MyBot_01"]); // 拿掉第二個 BOT
});
