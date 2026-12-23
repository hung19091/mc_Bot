import test from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseIncomeLog, readIncome, firstLogDate } from "./income.mjs";

const LOG = [
  "[00:10:14.305] 📋 [任務] 開始執行：【奇幻遭遇】邪惡轉職／擊殺 掠奪者 2 / 24",
  "[00:11:00.000] 📋 [任務] 開始執行：【奇幻遭遇】邪惡轉職／擊殺 掠奪者 9 / 24", // 重跑：時間從第一次算
  "[00:13:12.893] 🔕 [私訊主人已關閉] ✅ 任務 【奇幻遭遇】邪惡轉職 完成，綠寶石 +51,614，餘額 3,085,716。",
  "[00:13:34.138] 📋 [任務] 開始執行：【終界工程 IV】／破壞 終界石 0 / 512",
  "[00:23:33.200] 💵 [收入] 【終界工程 IV】 +39887 本金 16699 加碼 23188 餘額 3133936",
  "[00:23:33.233] 🔕 [私訊主人已關閉] ✅ 任務 【終界工程 IV】 完成，綠寶石 +39,887（本金 16,699＋加碼 23,188），餘額 3,133,936。",
  "[00:23:34.000] 💬 [聊天:system] [你 -> HIRO_QQX] ✅ 任務 【終界工程 IV】 完成，綠寶石 +39,887（本金 16,699＋加碼 23,188），餘額 3,133,936。",
  "[01:19:06.184] ⏭️ [任務] 設定為跳過：【海底農場 IV】／成熟收穫 海鞘 0 / 128，執行 /qskip",
  "[02:12:42.032] 📨 [任務] ⏭️ 任務「【沙工藝】 IV」等了 20 分鐘沒設定，已在 tasks.js 待新增區加上 skip",
  "[02:20:00.000] 🔕 [私訊主人已關閉] 任務 【施肥 IV】 結束了，但綠寶石沒有增加（可能逾期或被跳過）。",
  "[02:30:00.000] 💵 [收入] 【農場 IV】 +5592 餘額 3139528",
  "沒有時間的行略過"
].join("\r\n");

test("parseIncomeLog：新舊兩種收入行都讀，同一筆只算一次；算出做了多久；跳過、沒收入另外數", () => {
  const { records, skips, noGain } = parseIncomeLog(LOG, "2026-12-22");
  assert.deepStrictEqual(records.map((r) => [r.name, r.earned, r.reward, r.bonus, r.balance]), [
    ["【奇幻遭遇】邪惡轉職", 51614, null, null, 3085716],
    ["【終界工程 IV】", 39887, 16699, 23188, 3133936],
    ["【農場 IV】", 5592, null, null, 3139528]
  ]);
  assert.strictEqual(records[0].durationMs, (2 * 60 + 58) * 1000);
  assert.strictEqual(records[0].at, new Date("2026-12-22T00:13:12").getTime());
  assert.strictEqual(records[2].durationMs, null); // 沒看到開始執行
  assert.strictEqual(skips.length, 1);
  assert.deepStrictEqual(noGain.map((n) => n.name), ["【施肥 IV】"]);
});

test("readIncome：讀最近幾天的檔案，沒檔案的日子也列出來", () => {
  const dir = mkdtempSync(join(tmpdir(), "panel-income-"));
  writeFileSync(join(dir, "2026-12-22.txt"), LOG);
  writeFileSync(join(dir, "2026-12-23.txt"), "[09:00:00.000] 💵 [收入] 【施肥 IV】 +7008 餘額 1");
  writeFileSync(join(dir, "2026-12-01.txt"), "[09:00:00.000] 💵 [收入] 【很久以前】 +1 餘額 1");
  const result = readIncome(dir, 3, new Date(2026, 11, 23, 12));
  assert.deepStrictEqual(result.days, ["2026-12-21", "2026-12-22", "2026-12-23"]);
  assert.strictEqual(result.records.length, 4);
  assert.strictEqual(firstLogDate(dir), "2026-12-01");
  assert.strictEqual(firstLogDate(join(dir, "nope")), null);
});
