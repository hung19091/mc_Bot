import test from "node:test";
import assert from "node:assert";
import { join } from "node:path";
import { resolveBotList } from "./botList.mjs";

const options = { defaultUsername: "HIRO_NAGA", root: "/root", script: "index.js" };

test("resolveBotList：第一個沒寫帳號用 config.js 的；第二個記錄放 logs/帳號/", () => {
  const { bots, errors } = resolveBotList([{ id: "main" }, { id: "bot2", username: "ALT_01", autoStart: false }], options);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(bots.map((b) => [b.id, b.username, b.autoStart, b.logDir]), [
    ["main", "HIRO_NAGA", true, null],
    ["bot2", "ALT_01", false, join("/root", "logs", "ALT_01")]
  ]);
});

test("resolveBotList：沒有 bots.js 就開 config.js 的帳號；寫錯的略過並說明", () => {
  assert.deepStrictEqual(resolveBotList(undefined, options).bots.map((b) => b.username), ["HIRO_NAGA"]);
  const { bots, errors } = resolveBotList([
    { id: "main" },
    { id: "main", username: "ALT_01" },          // id 重複
    { id: "b3", username: "第二個帳號" }           // 範本沒改
  ], options);
  assert.deepStrictEqual(bots.map((b) => b.id), ["main"]);
  assert.strictEqual(errors.length, 2);           // 超過兩個那條先截掉，剩下 id 重複的一條 + 截掉的提醒
  assert.match(errors.join("\n"), /最多同時開 2 個/);
  assert.match(errors.join("\n"), /id「main」重複/);

  const same = resolveBotList([{ id: "a" }, { id: "b", username: "hiro_naga" }], options);
  assert.match(same.errors[0], /重複了（同一個帳號開兩個會互相擠下線）/);
  const bad = resolveBotList([{ id: "a", username: "第二個帳號" }], options);
  assert.deepStrictEqual(bad.bots, []);
  assert.match(bad.errors[0], /不是遊戲帳號名稱/);
});

test("resolveBotList：retreatOnDamage 每個 BOT 分開設，沒寫是 null（照 config.js）", () => {
  const { bots, errors } = resolveBotList([{ id: "main" }, { id: "b2", username: "ALT_01", retreatOnDamage: true }], options);
  assert.deepStrictEqual(bots.map((b) => b.retreatOnDamage), [null, true]);
  assert.deepStrictEqual(errors, []);
  const typo = resolveBotList([{ id: "main", retreatOnDamage: "yes" }], options);
  assert.strictEqual(typo.bots[0].retreatOnDamage, null);
  assert.match(typo.errors[0], /retreatOnDamage 要寫 true 或 false/);
});
