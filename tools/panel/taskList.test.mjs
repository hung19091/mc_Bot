import test from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateRules, readTaskList, PENDING_MARKER } from "./taskList.mjs";

const SOURCE = [
  "// match：說明裡的不算",
  "module.exports = [",
  "    {",
  "        match: '農場',",
  "        steps: [{ cmd: '/warp a' }]",
  "    },",
  "    { match: ['工藝', '鵝卵石'], skip: true },",
  `    ${PENDING_MARKER}`,
  "    { match: '染料', skip: true }",
  "];"
].join("\r\n");
const RULES = [{ match: "農場", steps: [{ cmd: "/warp a" }] }, { match: ["工藝", "鵝卵石"], skip: true }, { match: "染料", skip: true }];

test("locateRules：照順序對到每條規則的行號，待新增區後面的標出來", () => {
  assert.deepStrictEqual(locateRules(SOURCE, RULES), [
    { line: 4, pending: false }, { line: 7, pending: false }, { line: 9, pending: true }
  ]);
});

test("locateRules：規則數跟 match: 數對不上（用程式組的）就用文字找", () => {
  const extra = [...RULES, { match: "染料", idle: true }];
  const where = locateRules(SOURCE, extra);
  assert.strictEqual(where[0].line, 4);
  assert.deepStrictEqual(where[3], { line: 9, pending: true });
});

test("readTaskList：格式錯回傳錯誤，對的回傳規則和位置", () => {
  const dir = mkdtempSync(join(tmpdir(), "panel-tasks-"));
  const file = join(dir, "tasks.js");
  writeFileSync(file, SOURCE);
  const ok = readTaskList({ TASKS_PATH: file, loadTaskRules: () => ({ rules: RULES, errors: [], warnings: ["小心"] }) });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.warnings, ["小心"]);
  assert.deepStrictEqual(ok.rules[2], { index: 2, line: 9, pending: true, rule: { match: "染料", skip: true } });
  const bad = readTaskList({ TASKS_PATH: file, loadTaskRules: () => ({ rules: null, errors: ["語法錯誤（第 3 行附近）"] }) });
  assert.deepStrictEqual(bad, { ok: false, errors: ["語法錯誤（第 3 行附近）"], warnings: [], rules: [], path: file });
});
