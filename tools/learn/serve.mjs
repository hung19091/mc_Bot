// 專案互動教學網站（只在自己電腦上跑）。
//   node tools/learn/serve.mjs            啟動並打開瀏覽器（或直接雙擊根目錄的 learn(開啟教學網站).cmd）
//   node tools/learn/serve.mjs --no-open  只啟動
// 不需要安裝任何套件。學習進度存在 tools/learn/course/progress.json。
// 環境變數 LEARN_PORT、LEARN_PROGRESS 可覆寫連接埠與進度檔（測試用，避免動到真正的進度）。
import { spawn } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, relative, resolve, sep } from "node:path";
import { COURSE_DIR, LEARN_DIR, ROOT, loadConfig, loadCourse } from "./content.mjs";

const config = await loadConfig();
const PORT = Number(process.env.LEARN_PORT) || config.port;
const URL_ = `http://127.0.0.1:${PORT}/`;
const WEB = join(LEARN_DIR, "web");
const PROGRESS = resolve(process.env.LEARN_PROGRESS || join(COURSE_DIR, "progress.json"));
const ROOT_URL = ROOT.replaceAll("\\", "/");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const STATIC = new Set(["index.html", "style.css", "app.js", "markdown.js", "ui.js"]);

const emptyProgress = () => ({ version: 1, done: {}, wrong: {}, notes: {}, flags: {}, last: "" });

async function readProgress() {
  try {
    return { ...emptyProgress(), ...JSON.parse(await readFile(PROGRESS, "utf8")) };
  } catch (e) {
    if (e.code === "ENOENT") return emptyProgress();
    throw new Error(`progress.json 讀不出來（${e.message}）。請先修好或改名，避免進度被覆蓋。`);
  }
}

let saving = Promise.resolve();
function writeProgress(data) {
  // 排隊寫入；先寫暫存檔再改名，寫到一半關掉也不會弄壞原檔。
  saving = saving.catch(() => {}).then(async () => {
    await writeFile(`${PROGRESS}.tmp`, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await rename(`${PROGRESS}.tmp`, PROGRESS);
  });
  return saving;
}

async function readBody(req) {
  let s = "";
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 1_000_000) throw new Error("內容太大");
  }
  return JSON.parse(s || "{}");
}

const server = createServer(async (req, res) => {
  const send = (status, body, type = "application/json") => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
  };
  try {
    // 只接受直接連本機的請求（擋掉其他網站透過網域指向 127.0.0.1 的手法）。
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return send(403, { error: "forbidden" });
    const path = new URL(req.url, URL_).pathname;
    if (path === "/api/course") {
      const { stages, errors } = loadCourse(); // 每次重讀：改了教材或程式，重新整理網頁就看得到
      const { title, subtitle } = config;
      const progressPath = relative(ROOT, PROGRESS).split(sep).join("/");
      return send(200, { title, subtitle, progressPath, stages, errors, root: ROOT_URL });
    }
    if (path === "/api/progress") {
      if (req.method === "GET") return send(200, await readProgress());
      if (req.method === "PUT" && req.headers["content-type"]?.startsWith("application/json")) {
        const data = await readBody(req);
        if (data.version !== 1 || typeof data.done !== "object") return send(400, { error: "格式不正確" });
        await writeProgress(data);
        return send(200, { ok: true });
      }
    }
    if (path.startsWith("/api/sim/") && req.method === "POST") {
      const name = path.slice("/api/sim/".length);
      if (!Object.hasOwn(config.sims, name)) return send(404, { error: "沒有這個模擬器" });
      return send(200, await config.sims[name](await readBody(req)));
    }
    if (path === "/course/widgets.mjs") {
      const source = await readFile(join(COURSE_DIR, "widgets.mjs"), "utf8").catch(() => "export default {};");
      return send(200, source, "text/javascript");
    }
    const name = path === "/" ? "index.html" : path.slice(1);
    if (STATIC.has(name)) return send(200, await readFile(join(WEB, name), "utf8"), TYPES[extname(name)]);
    return send(404, { error: "not found" });
  } catch (e) {
    console.error(e);
    send(500, { error: e.message });
  }
});

function openBrowser() {
  if (process.argv.includes("--no-open")) return;
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", URL_]]
    : [process.platform === "darwin" ? "open" : "xdg-open", [URL_]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
}

server.on("error", async (e) => {
  if (e.code !== "EADDRINUSE") throw e;
  const other = await fetch(`${URL_}api/course`).then((r) => r.json()).catch(() => null);
  if (other?.root !== ROOT_URL) {
    console.error(`連接埠 ${PORT} 被其他程式占用。請在 tools/learn/course/course.mjs 改 port。`);
    process.exit(1);
  }
  console.log(`${config.title} 已經開著：${URL_}`);
  openBrowser();
});
server.listen(PORT, "127.0.0.1", () => {
  const { errors } = loadCourse();
  console.log(`${config.title}：${URL_}\n關閉這個視窗（或按 Ctrl+C）就會停止。`);
  if (errors.length) console.log(`教材有 ${errors.length} 個問題，執行 node tools/learn/check.mjs 查看。`);
  openBrowser();
});
