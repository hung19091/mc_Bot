// 控制台「設定」畫面：把 config.local.js 變成表單、檢查填的內容、再寫回 config.local.js。
// 表單沒有的欄位（例如自己加的 DAMAGE_RETREAT、MASTER_NOTIFY）照原本的保留；寫之前先把舊檔備份成 config.local.js.bak。
import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HOSTS = ["jp.mcfallout.net", "mcfallout.net"];
const NAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/; // 遊戲帳號名稱
const DEFAULT_WAIT = 7;                     // 傳送指令沒寫秒數就等這麼久
const MAX_TEXT = 300;

/** 傳送指令清單 → 文字框（一行一個，秒數不是預設值才寫「| 秒數」）。 */
export function commandsToText(list) {
  if (!Array.isArray(list)) return "";
  return list.map((step) => (step.wait === undefined || step.wait === DEFAULT_WAIT ? step.cmd : `${step.cmd} | ${step.wait}`)).join("\n");
}

/**
 * 文字框 → 傳送指令清單。一行一個指令，後面可加「| 秒數」（送出後等幾秒，沒寫等 7 秒）。
 * @returns {{list: {cmd: string, wait: number}[], errors: string[]}}
 */
export function parseCommandLines(text, label) {
  const list = [];
  const errors = [];
  String(text || "").split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const bar = line.lastIndexOf("|");
    const cmd = (bar >= 0 ? line.slice(0, bar) : line).trim();
    const waitText = bar >= 0 ? line.slice(bar + 1).trim() : "";
    const wait = waitText === "" ? DEFAULT_WAIT : Number(waitText);
    if (!isCommand(cmd)) errors.push(`${label}第 ${index + 1} 行要是 / 開頭的指令`);
    else if (!(Number.isFinite(wait) && wait >= 0 && wait <= 60)) errors.push(`${label}第 ${index + 1} 行的秒數要是 0～60`);
    else list.push({ cmd, wait });
  });
  return { list, errors };
}

const isCommand = (value) => typeof value === "string" && value.startsWith("/") && value.length <= 100 && !/[\r\n]/.test(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * 目前的設定 → 表單的值。只拿 config.local.js 自己寫的（加上 config.js 的預設值），
 * 跟著基地走的（沒寫的丟雜物、合成區）留空，畫面上才看得出「沒另外寫」。
 * @param {object} defaults config.js 的預設值
 * @param {object|null} local config.local.js 的內容
 */
export function formFromConfig(defaults, local) {
  const own = local || {};
  const pick = (...keys) => keys.reduce((obj, key) => (obj && typeof obj === "object" ? obj[key] : undefined), own);
  const fallback = (...keys) => keys.reduce((obj, key) => (obj && typeof obj === "object" ? obj[key] : undefined), defaults);
  const value = (...keys) => pick(...keys) ?? fallback(...keys) ?? "";
  const bots = Array.isArray(own.BOTS) ? own.BOTS : defaults.BOTS || [];
  const [main = {}, second] = bots;
  return {
    master: value("MY_MASTER_ID"),
    botUsername: main.username || pick("BOT_OPTIONS", "username") || "", // 帳號寫在 BOTS 第一個（舊寫法在 BOT_OPTIONS）
    host: value("BOT_OPTIONS", "host"),
    base: value("WARP_BASE_COMMAND"),
    signOwner: pick("SIGN_OWNER") ?? "",
    digArea: value("TASK_PLACES", "digArea"),
    cobbleHome: value("TASK_PLACES", "cobbleHome"),
    animalArea: value("TASK_PLACES", "animalArea"),
    tossWarp: pick("TOSS_WARP_COMMAND") || "",
    makeCommands: commandsToText(pick("MAKE", "STATION_COMMANDS")),
    litematicaDir: value("BUILD", "LITEMATICA_CONFIG_DIR"),
    materialWarp: value("BUILD", "MATERIAL_STATION", "warp"),
    siteCommands: commandsToText(value("BUILD", "SITE_COMMANDS")),
    mainAutoStart: main.autoStart !== false,
    mainRetreat: main.retreatOnDamage === true,
    bot2Enabled: Boolean(second),
    bot2Username: second?.username || "",
    bot2AutoStart: second ? second.autoStart !== false : false,
    bot2Retreat: second?.retreatOnDamage === true
  };
}

/**
 * 檢查表單，轉成要蓋到 config.local.js 的設定。
 * @param {object} form 網頁送來的值
 * @param {object|null} local 原本的 config.local.js（沿用 BOTS 的 id）
 * @returns {{errors: string[], warnings: string[], values: object|null}}
 */
export function validateSetup(form, local = null) {
  const errors = [];
  const warnings = [];
  const f = form && typeof form === "object" ? form : {};
  const master = text(f.master);
  const botUsername = text(f.botUsername);
  const host = text(f.host);
  const base = text(f.base);
  const signOwner = text(f.signOwner);
  if (!NAME_PATTERN.test(master)) errors.push("主人的遊戲 ID 要是 3～16 個英文、數字、底線");
  if (!NAME_PATTERN.test(botUsername)) errors.push("BOT 帳號要是 3～16 個英文、數字、底線");
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(host)) errors.push("伺服器位址不對");
  if (!isCommand(base)) errors.push("回基地的指令要是 / 開頭，例如 /warp 某處");
  if (signOwner.length > 32 || /[\r\n]/.test(signOwner)) errors.push("告示牌擁有者太長");

  const places = {};
  for (const [key, label] of [["digArea", "挖方塊的地方"], ["cobbleHome", "鵝卵石出料口的 home"], ["animalArea", "釣竿飼料區"]]) {
    places[key] = text(f[key]);
    if (places[key] && !isCommand(places[key])) errors.push(`${label}要是 / 開頭的指令（不用就留空）`);
  }
  const tossWarp = text(f.tossWarp);
  if (tossWarp && !isCommand(tossWarp)) errors.push("丟雜物的地方要是 / 開頭的指令（不用就留空）");
  const materialWarp = text(f.materialWarp);
  if (materialWarp && !isCommand(materialWarp)) errors.push("材料站要是 / 開頭的指令（不用就留空）");
  const make = parseCommandLines(f.makeCommands, "合成區指令");
  const site = parseCommandLines(f.siteCommands, "回工地指令");
  errors.push(...make.errors, ...site.errors);

  const litematicaDir = text(f.litematicaDir);
  if (litematicaDir.length > MAX_TEXT || /[\r\n]/.test(litematicaDir)) errors.push("Litematica 資料夾路徑不對");
  else if (litematicaDir && !existsSync(litematicaDir)) warnings.push(`找不到 Litematica 資料夾「${litematicaDir}」，建築模式會讀不到投影（還是會先存起來）`);

  const oldBots = Array.isArray(local?.BOTS) ? local.BOTS : [];
  const mainBot = { id: oldBots[0]?.id || "main", username: botUsername, autoStart: f.mainAutoStart !== false };
  if (f.mainRetreat === true) mainBot.retreatOnDamage = true;
  const bots = [mainBot];
  if (f.bot2Enabled === true) {
    const username = text(f.bot2Username);
    if (!NAME_PATTERN.test(username)) errors.push("第二個 BOT 的帳號要是 3～16 個英文、數字、底線");
    else if (username.toLowerCase() === botUsername.toLowerCase()) errors.push("第二個 BOT 的帳號不能跟第一個一樣");
    const id = oldBots[1]?.id && oldBots[1].id !== mainBot.id ? oldBots[1].id : "bot2";
    const second = { id, username, autoStart: f.bot2AutoStart === true };
    if (f.bot2Retreat === true) second.retreatOnDamage = true;
    bots.push(second);
  }
  if (errors.length > 0) return { errors, warnings, values: null };

  const values = {
    MY_MASTER_ID: master,
    WARP_BASE_COMMAND: base,
    SIGN_OWNER: signOwner,
    TASK_PLACES: places,
    TOSS_WARP_COMMAND: tossWarp || undefined,
    MAKE: { STATION_COMMANDS: make.list.length > 0 ? make.list : undefined },
    BUILD: { LITEMATICA_CONFIG_DIR: litematicaDir, MATERIAL_STATION: { warp: materialWarp }, SITE_COMMANDS: site.list },
    BOT_OPTIONS: { host, username: undefined }, // 帳號只寫在 BOTS，舊的 BOT_OPTIONS.username 拿掉
    BOTS: bots
  };
  return { errors, warnings, values };
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** 表單的值蓋到原本的 config.local.js 上：表單有的欄位換掉、沒的照舊；值是 undefined 的拿掉（回到跟著基地走）。 */
export function mergeLocal(local, values) {
  const result = { ...(isPlainObject(local) ? local : {}) };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete result[key];
    else if (isPlainObject(value) && isPlainObject(result[key])) result[key] = mergeLocal(result[key], value);
    else if (isPlainObject(value)) result[key] = mergeLocal({}, value);
    else result[key] = value;
  }
  return result;
}

// 寫出來的檔案每個欄位上面的說明
const COMMENTS = {
  MY_MASTER_ID: "你的主要遊戲 ID：BOT 只聽這個人的私訊",
  WARP_BASE_COMMAND: "回基地的指令（任務回家、存倉、補裝備、受傷撤退都會用）",
  SIGN_OWNER: "箱子告示牌上要寫的擁有者（'' 代表不用寫）",
  TASK_PLACES: "tasks.js 用到的自己的傳送點；沒填的地點，那幾個任務會直接 /qskip 跳過",
  "TASK_PLACES.digArea": "挖方塊的地方",
  "TASK_PLACES.cobbleHome": "鵝卵石出料口旁邊的 home",
  "TASK_PLACES.animalArea": "放「釣竿飼料區」箱子的地方",
  TOSS_WARP_COMMAND: "挖土背包滿了去哪裡丟雜物（沒寫就回基地丟）",
  MAKE: "自動合成",
  "MAKE.STATION_COMMANDS": "傳送到合成區的指令（沒寫就只送 WARP_BASE_COMMAND），wait 是送出後等幾秒",
  BUILD: "建築模式",
  "BUILD.LITEMATICA_CONFIG_DIR": "Litematica 設定資料夾（遊戲的 .minecraft/config/litematica）",
  "BUILD.MATERIAL_STATION": "材料站的傳送指令",
  "BUILD.SITE_COMMANDS": "從材料站回工地的指令（空的話要用 /tpahere 帶 BOT 過去）",
  BOT_OPTIONS: "伺服器連線設定",
  BOTS: "要開哪些 BOT（最多兩個，控制台每個一個分頁）。第一個是主要的 BOT，直接開小黑窗時也是登入這個"
};
const ORDER = ["MY_MASTER_ID", "WARP_BASE_COMMAND", "BOTS", "SIGN_OWNER", "BOT_OPTIONS", "TASK_PLACES", "TOSS_WARP_COMMAND", "MAKE", "BUILD"];

/** JS 字串（單引號，跳脫掉會打斷字串的字元）。 */
function quote(value) {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")}'`;
}
const keyText = (key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key));

/** 把設定值寫成 JS 文字；碰到函式之類寫不出來的就丟錯誤（不要弄壞使用者的檔）。 */
function literal(value, indent, path) {
  const pad = "    ".repeat(indent);
  const inner = "    ".repeat(indent + 1);
  if (value === null) return "null";
  if (typeof value === "string") return quote(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path} 不是一般的數字`);
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item, i) => literal(item, indent + 1, `${path}[${i}]`));
    return `[\n${items.map((item) => `${inner}${item}`).join(",\n")}\n${pad}]`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    const flat = entries.every(([, v]) => v === null || ["string", "number", "boolean"].includes(typeof v));
    if (flat && path.includes("[")) return `{ ${entries.map(([k, v]) => `${keyText(k)}: ${literal(v, 0, `${path}.${k}`)}`).join(", ")} }`;
    const lines = entries.map(([k, v]) => {
      const childPath = path ? `${path}.${k}` : k;
      const comment = COMMENTS[childPath];
      return `${comment ? `${inner}// ${comment}\n` : ""}${inner}${keyText(k)}: ${literal(v, indent + 1, childPath)}`;
    });
    return `{\n${lines.join(indent === 0 ? ",\n\n" : ",\n")}\n${pad}}`; // 最外層每項之間空一行
  }
  throw new Error(`${path} 是程式碼或特殊的值，控制台沒辦法幫你改，請直接編輯 config.local.js`);
}

/** 整份 config.local.js 的內容。 */
export function renderLocalConfig(config) {
  const keys = [...ORDER.filter((key) => key in config), ...Object.keys(config).filter((key) => !ORDER.includes(key))];
  const ordered = Object.fromEntries(keys.filter((key) => config[key] !== undefined).map((key) => [key, config[key]]));
  const body = literal(ordered, 0, "");
  return [
    "// 自己的設定（不會進 git，可以放心寫帳號）。這裡有寫的欄位會蓋過 config.js 的預設值，沒寫的照預設值。",
    "// 控制台的「⚙ 設定」畫面存檔時會重寫這個檔（說明文字會換成標準的，舊檔備份在 config.local.js.bak）；",
    "// 也可以直接編輯，其他能改的設定看 config.js 的說明。",
    `module.exports = ${body};`,
    ""
  ].join("\r\n").replace(/\n/g, "\r\n").replace(/\r\r\n/g, "\r\n");
}

/** 存檔：先備份舊檔，再寫新的。 */
export function writeLocalConfig(file, content) {
  if (existsSync(file)) copyFileSync(file, `${file}.bak`);
  writeFileSync(file, content, "utf8");
}

/**
 * 找這台電腦上的 Litematica 設定資料夾（官方啟動器、Prism、Modrinth、CurseForge），給設定畫面當選項。
 * @param {{appData?: string, userProfile?: string, current?: string}} where
 */
export function findLitematicaDirs({ appData, userProfile, current } = {}) {
  const found = [];
  const add = (dir) => { if (dir && existsSync(dir) && !found.includes(dir)) found.push(dir); };
  const instances = (root, ...tail) => {
    try {
      for (const name of readdirSync(root)) add(join(root, name, ...tail));
    } catch {
      // 沒有這個啟動器
    }
  };
  add(current);
  if (appData) {
    add(join(appData, ".minecraft", "config", "litematica"));
    instances(join(appData, "PrismLauncher", "instances"), "minecraft", "config", "litematica");
    instances(join(appData, "PrismLauncher", "instances"), ".minecraft", "config", "litematica");
    instances(join(appData, "ModrinthApp", "profiles"), "config", "litematica");
  }
  if (userProfile) instances(join(userProfile, "curseforge", "minecraft", "Instances"), "config", "litematica");
  return found;
}
