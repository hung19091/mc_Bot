// 控制台整合測試：實際啟動 serve.mjs（換成假 BOT、隨機連接埠），走一遍網頁會用到的 API。
import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

const getState = async () => (await (await fetch(`${BASE}/api/state`)).json()).bots[0];
const post = (path, body = {}, headers = { "content-type": "application/json" }) =>
  fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

test("控制台：自動啟動 BOT、收狀態和登入代碼、送指令、擋掉不安全的請求、關閉 BOT", async (t) => {
  const server = spawn(process.execPath, [join(HERE, "serve.mjs"), "--no-open"], {
    env: { ...process.env, PANEL_PORT: String(PORT), PANEL_BOT_SCRIPT: join(HERE, "fixtures", "fakeBot.js") },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  server.stdout.on("data", (d) => { output += d; });
  server.stderr.on("data", (d) => { output += d; });
  t.after(() => server.kill());

  // 網頁
  const page = await waitFor(async () => (await fetch(`${BASE}/`)).text());
  assert.match(page, /mc_Bot 控制台/);

  // 自動啟動 BOT，收到狀態；登入成功後代碼清掉
  const bot = await waitFor(async () => { const b = await getState(); return b.status?.online && b; });
  assert.strictEqual(bot.running, true);
  assert.strictEqual(bot.status.username, "FAKE");
  assert.strictEqual(bot.msa, null);
  assert.ok(bot.logs.some((entry) => entry.text === "假 BOT 啟動"));

  // 送指令 → BOT 收到，記錄回到網頁
  assert.strictEqual((await post(`/api/bots/main/command`, { text: "go" })).status, 200);
  await waitFor(async () => (await getState()).logs.some((entry) => entry.text === "收到指令：go"));
  assert.match(output, /收到指令：go/); // 小黑窗也印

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
