// mc_Bot 的教學網站設定。引擎（上一層資料夾）是通用的，專案專屬的東西都寫在 course/ 裡。
import { createRequire } from "node:module";

// 互動模擬器直接呼叫「真正的」BOT 程式（CommonJS），不在網頁裡另外抄一份。
// 改了 src/ 的程式要重開網站；tasks.js 每次都重新讀，不用重開。
const require = createRequire(import.meta.url);
const mod = (path) => require(`../../../${path}`);

export default {
  title: "mc_Bot 學院",
  subtitle: "跟著課程一步步看懂廢土 BOT：挖土、任務、走位、採收。程式片段直接讀自你目前的專案。",

  // 提醒「還沒有任何一堂課提到」的程式檔（測試檔不算）。
  coverage: { dirs: ["src"], pattern: /(?<!\.test)\.js$/, skip: ["node_modules"] },

  // 通用引擎的程式不可以出現這些字（check.mjs 檢查），專案內容只能放在 course/。
  engineForbidden: ["mc_Bot", "mineflayer", "廢土", "tasks.js"],

  // 網頁用 sim("名稱", 參數) 呼叫。
  sims: {
    /** 貼上 board 印出的側邊欄 → 解析結果與會套用 tasks.js 的哪一條。 */
    async sidebar({ text }) {
      const { parseTaskSidebar, findTaskRule } = mod("src/task/taskInfo.js");
      const { loadTaskRules } = mod("src/task/taskRules.js");
      const lines = String(text ?? "").split(/\r?\n/).filter((line) => line.trim());
      const info = parseTaskSidebar(lines);
      const { rules, errors } = loadTaskRules();
      const rule = rules && info.status === "active" ? findTaskRule(rules, info) : null;
      return { info, rule: rule && { index: rules.indexOf(rule) + 1, text: JSON.stringify(rule) }, errors };
    },

    /** F3 角度 ⇄ mineflayer 弧度。 */
    async angles({ yaw, pitch }) {
      const { fromMinecraftAngles, toMinecraftAngles } = mod("src/core/utils.js");
      const radians = fromMinecraftAngles(Number(yaw) || 0, Number(pitch) || 0);
      return { radians, back: toMinecraftAngles(radians.yaw, radians.pitch) };
    },

    /** 主人私訊／公頻訊息會不會被當成指令。 */
    async chat({ message, position }) {
      const { parseMasterMessage, isMasterTeleportRequest } = mod("src/commands/chatCommands.js");
      const { MY_MASTER_ID } = mod("config.js");
      const msg = String(message ?? "").trim();
      return {
        masterId: MY_MASTER_ID,
        parsed: parseMasterMessage(msg, position, MY_MASTER_ID),
        teleport: isMasterTeleportRequest(msg, position, MY_MASTER_ID),
      };
    },

    /** 任務完成後私訊主人的那句話。 */
    async payout({ reward, start, end }) {
      const { describeResult } = mod("src/task/payout.js");
      const num = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
      return { text: describeResult({ taskName: "【示範任務】 IV", reward: num(reward) }, num(start), num(end)) };
    },

    /** 挖土主循環：依目前狀況，每條規則成不成立、最後選哪一條。 */
    async fsm({ damage, stuck, food, steak, shovel, pickaxe, emptySlots, pendingStorage, inWild }) {
      const fsm = mod("src/mining/fsm.js");
      const saved = { ...fsm.state };
      const items = [];
      if (shovel) items.push({ name: "iron_shovel", count: 1 });
      if (pickaxe) items.push({ name: "iron_pickaxe", count: 1 });
      if (Number(steak) > 0) items.push({ name: "cooked_beef", count: Number(steak) });
      const position = { x: 0, y: 64, z: 0 };
      const bot = {
        food: Number(food),
        inventory: { items: () => items, emptySlotCount: () => Number(emptySlots) },
        entity: { position },
      };
      // 每條規則都從同一個狀況開始判斷（卡住偵測會改動 state）
      const setup = () => Object.assign(fsm.state, saved, {
        damageDetected: damage === true,
        pendingStorage: pendingStorage === true,
        isInWild: inWild === true,
        // 「卡住」：正在野外挖土、位置沒變、上一輪找不到泥土
        isLoopRunning: stuck === true,
        currentState: stuck === true ? "Mine" : "Idle",
        miningLastPosition: stuck === true ? { ...position } : null,
        lastMiningTargetCount: stuck === true ? 0 : null,
      });
      try {
        const results = fsm.rules.map((rule) => {
          setup();
          return { name: rule.name, priority: rule.priority, hit: Boolean(rule.condition(bot)) };
        });
        setup();
        const chosen = fsm.pickRule(bot);
        return { results, chosen: chosen && { name: chosen.name, priority: chosen.priority } };
      } finally {
        for (const key of Object.keys(fsm.state)) delete fsm.state[key];
        Object.assign(fsm.state, saved);
      }
    },
  },
};
