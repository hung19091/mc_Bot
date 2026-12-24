import test from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { commandsToText, parseCommandLines, formFromConfig, validateSetup, mergeLocal, renderLocalConfig, writeLocalConfig, findLitematicaDirs } from "./setup.mjs";

const require = createRequire(import.meta.url);
const DEFAULTS = {
  MY_MASTER_ID: "", WARP_BASE_COMMAND: "", SIGN_OWNER: "",
  TASK_PLACES: { digArea: "", cobbleHome: "", animalArea: "" },
  BUILD: { LITEMATICA_CONFIG_DIR: "", MATERIAL_STATION: { warp: "", standY: 46 }, SITE_COMMANDS: [] },
  BOT_OPTIONS: { host: "jp.mcfallout.net", username: "" },
  BOTS: [{ id: "main", autoStart: true }]
};
const GOOD = {
  master: "Steve_01", botUsername: "MyBot_01", host: "jp.mcfallout.net", base: "/warp base", signOwner: "MyBot_01",
  digArea: "", cobbleHome: "/homes stone", animalArea: "", tossWarp: "", makeCommands: "", litematicaDir: "", materialWarp: "",
  siteCommands: "", mainAutoStart: true, mainRetreat: false, bot2Enabled: false, bot2Username: "", bot2AutoStart: false, bot2Retreat: false
};
const tempDir = () => mkdtempSync(join(tmpdir(), "mcbot-setup-"));

test("傳送指令文字框：一行一個，「| 秒數」可省略（預設 7 秒），轉回文字只在不是 7 秒時寫秒數", () => {
  const { list, errors } = parseCommandLines("/ts 97 | 10\n\n  /homes A  \n", "回工地指令");
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(list, [{ cmd: "/ts 97", wait: 10 }, { cmd: "/homes A", wait: 7 }]);
  assert.strictEqual(commandsToText(list), "/ts 97 | 10\n/homes A");
  const bad = parseCommandLines("warp A\n/homes B | 99", "合成區指令");
  assert.deepStrictEqual(bad.errors, ["合成區指令第 1 行要是 / 開頭的指令", "合成區指令第 2 行的秒數要是 0～60"]);
});

test("formFromConfig：帳號從 BOTS 第一個拿（舊寫法在 BOT_OPTIONS），沒另外寫的丟雜物、合成區留空", () => {
  const form = formFromConfig(DEFAULTS, {
    MY_MASTER_ID: "ME", WARP_BASE_COMMAND: "/warp X", BOTS: [{ id: "main", username: "BOT_A" }, { id: "b2", username: "BOT_B", retreatOnDamage: true }]
  });
  assert.strictEqual(form.botUsername, "BOT_A");
  assert.strictEqual(form.tossWarp, "");
  assert.strictEqual(form.makeCommands, "");
  assert.strictEqual(form.host, "jp.mcfallout.net");
  assert.strictEqual(form.bot2Enabled, true);
  assert.strictEqual(form.bot2Retreat, true);
  assert.strictEqual(form.bot2AutoStart, true); // 沒寫 autoStart 就是會自動啟動
  assert.strictEqual(formFromConfig(DEFAULTS, { BOT_OPTIONS: { username: "OLD_ONE" } }).botUsername, "OLD_ONE");
  assert.strictEqual(formFromConfig(DEFAULTS, null).bot2Enabled, false);
});

test("validateSetup：必填、帳號格式、/ 開頭、第二個帳號不能重複都會擋下", () => {
  const { errors } = validateSetup({ ...GOOD, master: "a", base: "warp base", digArea: "home", bot2Enabled: true, bot2Username: "mybot_01" });
  assert.deepStrictEqual(errors, [
    "主人的遊戲 ID 要是 3～16 個英文、數字、底線",
    "回基地的指令要是 / 開頭，例如 /warp 某處",
    "挖方塊的地方要是 / 開頭的指令（不用就留空）",
    "第二個 BOT 的帳號不能跟第一個一樣"
  ]);
  assert.deepStrictEqual(validateSetup("亂寫").errors.length > 0, true);
});

test("validateSetup：帳號寫進 BOTS、拿掉 BOT_OPTIONS.username，沒填的丟雜物／合成區回到跟著基地走；找不到 Litematica 資料夾只提醒", () => {
  const { errors, warnings, values } = validateSetup(
    { ...GOOD, litematicaDir: "Z:\\沒有這個資料夾", bot2Enabled: true, bot2Username: "MyBot_02", bot2Retreat: true },
    { BOTS: [{ id: "first" }, { id: "second" }] }
  );
  assert.deepStrictEqual(errors, []);
  assert.match(warnings[0], /找不到 Litematica 資料夾/);
  assert.deepStrictEqual(values.BOTS, [
    { id: "first", username: "MyBot_01", autoStart: true },
    { id: "second", username: "MyBot_02", autoStart: false, retreatOnDamage: true }
  ]);
  assert.deepStrictEqual(values.BOT_OPTIONS, { host: "jp.mcfallout.net", username: undefined });
  assert.strictEqual(values.TOSS_WARP_COMMAND, undefined);
  assert.strictEqual(values.MAKE.STATION_COMMANDS, undefined);
});

test("mergeLocal：表單沒有的欄位照舊（同一個物件裡的也是），undefined 的拿掉", () => {
  const local = {
    MASTER_NOTIFY: true, TOSS_WARP_COMMAND: "/warp OLD",
    MAKE: { ROUND_MAX: 64, STATION_COMMANDS: [{ cmd: "/warp OLD", wait: 7 }] },
    BOT_OPTIONS: { username: "OLD", port: 25566 }
  };
  const { values } = validateSetup(GOOD, local);
  const merged = mergeLocal(local, values);
  assert.strictEqual(merged.MASTER_NOTIFY, true);
  assert.strictEqual("TOSS_WARP_COMMAND" in merged, false);
  assert.deepStrictEqual(merged.MAKE, { ROUND_MAX: 64 });
  assert.deepStrictEqual(merged.BOT_OPTIONS, { port: 25566, host: "jp.mcfallout.net" });
  assert.strictEqual(local.MAKE.ROUND_MAX, 64); // 原本的物件沒被改到
});

test("renderLocalConfig：寫出來的檔讀回來一模一樣；引號、反斜線不會打斷字串；程式碼寫不出來就報錯", () => {
  const config = mergeLocal({ DAMAGE_RETREAT: { enabled: true, healWaitMaxMs: 60000 }, "奇怪-key": null }, validateSetup({
    ...GOOD, base: "/warp it's", litematicaDir: "C:\\Users\\a\\litematica", siteCommands: "/ts 97 | 10\n/homes x"
  }).values);
  const dir = tempDir();
  const file = join(dir, "config.local.js");
  const text = renderLocalConfig(config);
  assert.ok(text.includes("\r\n"));
  assert.match(text, /\/\/ 回基地的指令/);
  writeFileSync(file, text);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(require(file))), JSON.parse(JSON.stringify(config)));
  assert.throws(() => renderLocalConfig({ hook: () => 1 }), /沒辦法幫你改/);
});

test("writeLocalConfig：有舊檔先備份成 .bak 再寫", () => {
  const dir = tempDir();
  const file = join(dir, "config.local.js");
  writeLocalConfig(file, "module.exports = { A: 1 };");
  assert.strictEqual(existsSync(`${file}.bak`), false);
  writeLocalConfig(file, "module.exports = { A: 2 };");
  assert.strictEqual(readFileSync(`${file}.bak`, "utf8"), "module.exports = { A: 1 };");
  assert.strictEqual(readFileSync(file, "utf8"), "module.exports = { A: 2 };");
});

test("findLitematicaDirs：找官方啟動器、Prism、Modrinth、CurseForge 裡有的資料夾，目前設定的排第一", () => {
  const appData = tempDir();
  const userProfile = tempDir();
  const official = join(appData, ".minecraft", "config", "litematica");
  const prism = join(appData, "PrismLauncher", "instances", "1.21", "minecraft", "config", "litematica");
  const curse = join(userProfile, "curseforge", "minecraft", "Instances", "Pack", "config", "litematica");
  const current = join(tempDir(), "litematica");
  for (const dir of [official, prism, curse, current]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(appData, "PrismLauncher", "instances", "沒裝"), { recursive: true });
  assert.deepStrictEqual(findLitematicaDirs({ appData, userProfile, current }), [current, official, prism, curse]);
  assert.deepStrictEqual(findLitematicaDirs({}), []);
});
