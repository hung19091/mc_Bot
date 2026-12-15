// mc_Bot 的互動模擬器。教材用 ```widget 名稱``` 放進課程；有規則的一律用 sim() 問伺服器（見 course.mjs）。
// 每個模擬器：名稱(box, { el, button, number, check, stepper, sim })。

const SIDEBAR_PRESETS = {
  "進行中（銅製，真實畫面）": "▲ 你位於 分流37-主世界\n綠寶石 ＄1,118,058元\n▲ 任務 【銅製工藝】 IV\n目標: 合成物品時消耗 銅製物品 0 / 128\n獎勵: ＄6,222元\n期限: 1:53:25 下個任務 08:26\n/qskip 跳過任務剩餘5次",
  "可接取（真實畫面）": "▲ 你位於 分流37-主世界\n綠寶石 ＄1,118,058元\n▲ 任務 尚無任務 可接取\n目標: 蹲下+左鍵 接取新任務\n/qskip 跳過任務剩餘5次",
  "歌萊果": "綠寶石 ＄1,118,058元\n▲ 任務 【終界農場 IV】\n目標: 成熟收穫 歌萊花、歌萊果 37 / 128\n獎勵: ＄6,222元",
  "冷卻中（真實畫面）": "綠寶石 ＄1,118,058元\n▲ 任務 冷卻中... 00:58\n目標: 請稍候片刻。",
  "讀取中": "綠寶石 ＄1,118,058元\n▲ 任務 讀取中...\n目標:",
  "還沒設定的任務（自己編的）": "綠寶石 ＄1,118,058元\n▲ 任務 【礦工之路 IV】\n目標: 挖取 鑽石礦 0 / 64\n獎勵: ＄9,000元",
};

const STATUS_TEXT = {
  active: "active 進行中 → 找 tasks.js 規則來做",
  available: "available 可接取 → 蹲下左鍵點地板接任務",
  none: "none 沒任務也不能接 → 等待",
  cooldown: "cooldown 冷卻中 → 讀出剩餘時間，睡到倒數結束再看",
  loading: "loading 讀取中（剛登入、換分流）→ 不是任務，等它讀完",
  unknown: "unknown 讀不到任務行 → 等待（/info 可以開關側邊欄）",
};

export default {
  sidebar(box, { el, button, sim }) {
    const input = el("textarea", { rows: 7, style: "width:100%;font-family:monospace" });
    input.value = Object.values(SIDEBAR_PRESETS)[0];
    const out = el("div", { class: "out" });
    const run = async () => {
      const { info, rule, errors } = await sim("sidebar", { text: input.value });
      const rows = [
        ["status", STATUS_TEXT[info.status]],
        ["taskName", info.taskName || "（空）"],
        ["targetName", info.targetName || "（空）"],
        ["進度", info.total ? `${info.progress} / ${info.total}` : "—"],
        ["cooldownMs 冷卻剩餘", info.cooldownMs === null ? "—" : `${info.cooldownMs / 1000} 秒`],
        ["reward 本金", info.reward ?? "—"],
        ["emeralds 餘額", info.emeralds ?? "—"],
      ];
      let verdict = "";
      if (errors.length) verdict = `⚠️ tasks.js 目前有錯：${errors[0]}`;
      else if (info.status === "active") verdict = rule ? `套用 tasks.js 第 ${rule.index} 條：${rule.text}` : "沒有符合的規則 → BOT 會私訊你「遇到還沒設定的任務」";
      out.replaceChildren(...rows.map(([k, v]) => el("div", {}, el("strong", {}, `${k}　`), String(v))), el("div", { style: "margin-top:6px" }, verdict));
    };
    box.append(
      el("div", { class: "row" }, ...Object.entries(SIDEBAR_PRESETS).map(([label, text]) => button(label, () => { input.value = text; run(); }))),
      input,
      el("div", { class: "row" }, button("解析", run, true)),
      out,
      el("div", { class: "muted" }, "可以直接貼上私訊 board 後小黑窗印出的內容（每行前面的分數和 | 要刪掉）。tasks.js 每次都重新讀，改完存檔再按一次就看得到。"),
    );
    run();
  },

  angles(box, { el, button, number, sim }) {
    const yaw = el("input", { type: "number", value: 90, step: "any" });
    const pitch = el("input", { type: "number", value: 30, step: "any" });
    const out = el("div", { class: "out" });
    const dirs = [[0, "南"], [90, "西"], [180, "北"], [-180, "北"], [-90, "東"]];
    const run = async () => {
      const { radians, back } = await sim("angles", { yaw: yaw.value, pitch: pitch.value });
      const near = dirs.find(([d]) => Math.abs(d - Number(yaw.value)) <= 45);
      out.replaceChildren(
        el("div", {}, `F3：左右 ${yaw.value}°（大約朝${near ? near[1] : "?"}）、上下 ${pitch.value}°（${Number(pitch.value) > 0 ? "往下看" : Number(pitch.value) < 0 ? "往上看" : "平視"}）`),
        el("div", {}, `→ mineflayer：yaw ${radians.yaw.toFixed(4)}、pitch ${radians.pitch.toFixed(4)}（弧度）`),
        el("div", {}, `→ 換回 F3：${back.yaw} / ${back.pitch}`),
      );
    };
    box.append(el("div", { class: "row" }, "F3 左右", yaw, "上下", pitch, button("換算", run, true)), out,
      el("div", { class: "muted" }, "試試 0（南）、90（西）、180 與 -180（都是北）、pitch -90（看正上方）。"));
    run();
  },

  chat(box, { el, button, sim }) {
    const presets = [
      ["主人私訊 task", "[HIRO_QQX -> 你] task", "system"],
      ["主人私訊 hello", "[HIRO_QQX -> 你] hello", "system"],
      ["別人私訊 throw", "[Stranger -> 你] throw", "system"],
      ["公頻假冒主人", "<路人> [HIRO_QQX -> 你] throw", "chat"],
      ["主人 tpa", "[系統] HIRO_QQX 想要傳送到你的位置", "system"],
      ["BOT 自己的回覆", "[你 -> HIRO_QQX] 收到，已停止工作。", "system"],
    ];
    const message = el("input", { style: "width:100%" });
    const position = el("select", {}, ...["system", "chat", "game_info"].map((p) => el("option", {}, p)));
    const out = el("div", { class: "out" });
    const run = async () => {
      const { masterId, parsed, teleport } = await sim("chat", { message: message.value, position: position.value });
      let text;
      if (teleport) text = `主人 ${masterId} 的傳送請求 → 自動 /tpaccept`;
      else if (!parsed) text = "不理會（不是主人送來的私訊）";
      else if (parsed.command) text = `執行指令「${parsed.command}」`;
      else text = `是主人私訊，但「${parsed.text}」不是指令 → 回覆可用指令清單`;
      out.textContent = text;
    };
    box.append(
      el("div", { class: "row" }, ...presets.map(([label, msg, pos]) => button(label, () => { message.value = msg; position.value = pos; run(); }))),
      el("div", { class: "row" }, message), el("div", { class: "row" }, "位置", position, button("判斷", run, true)), out);
    message.value = presets[0][1];
    run();
  },

  payout(box, { el, button, number, sim }) {
    const reward = number(6222);
    const start = number(1000000);
    const end = number(1010000);
    const out = el("div", { class: "out" });
    const run = async () => {
      const { text } = await sim("payout", { reward: reward.value, start: start.value, end: end.value });
      out.textContent = text;
    };
    box.append(el("div", { class: "row" }, "本金", reward, "任務前餘額", start, "發完獎後餘額", end, button("產生私訊", run, true)), out,
      el("div", { class: "muted" }, "試試：發完獎後餘額比本金還少、餘額沒變、把任務前餘額清空（讀不到）。"));
    run();
  },

  fsm(box, { el, button, number, check, sim }) {
    const [l1, damage] = check("剛受到傷害");
    const [l2, stuck] = check("在野外挖土、站著不動、附近沒泥土");
    const [l3, pending] = check("主人私訊了 storage");
    const [l4, inWild] = check("已經在野外", true);
    const [l5, shovel] = check("有鏟子", true);
    const [l6, pickaxe] = check("有十字鎬", true);
    const food = number(20);
    const steak = number(64);
    const empty = number(10);
    const out = el("div", { class: "out" });
    const run = async () => {
      const r = await sim("fsm", {
        damage: damage.checked, stuck: stuck.checked, pendingStorage: pending.checked, inWild: inWild.checked,
        shovel: shovel.checked, pickaxe: pickaxe.checked, food: food.value, steak: steak.value, emptySlots: empty.value,
      });
      out.replaceChildren(...r.results.map((x) => el("div", { class: x.name === r.chosen?.name && x.priority === r.chosen?.priority ? "" : "muted" },
        `${x.hit ? "✔" : "　"} ${String(x.priority).padStart(3)}　${x.name}${x.name === r.chosen?.name && x.priority === r.chosen?.priority ? "　← 這一輪執行" : ""}`)));
    };
    box.append(el("div", { class: "row" }, l1, l2, l3, l4), el("div", { class: "row" }, l5, l6),
      el("div", { class: "row" }, "飽食度", food, "牛排", steak, "背包空格", empty, button("判斷這一輪", run, true)), out,
      el("div", { class: "muted" }, "✔ 代表條件成立；由上往下（優先度高到低）第一個成立的就是這一輪要做的事。"));
    run();
  },

  taskflow(box, { stepper }) {
    stepper(box, [
      ["① 讀側邊欄", "每 5 秒 readTask()：scoreboard.js 追蹤到的每一行 → taskInfo.js 解析成 status。"],
      ["② 可接取 → 接任務", "accept.js：切空手（或泥土這類普通方塊）→ 蹲下 → 左鍵點腳下地板 → 確認側邊欄變了，最多 3 次。"],
      ["③ 進行中 → 找規則", "findTaskRule(getTaskRules(), info)：tasks.js 由上往下第一條符合的。沒有就私訊你。"],
      ["④ skip／idle", "skip：/qskip（20 秒內不重複）。idle：什麼都不做，等任務自己結束。"],
      ["⑤ 執行 steps", "steps.js 一步一步做：cmd 送指令、goto 走位、farm／harvest 開始背景採收（不會等它結束）。"],
      ["⑥ 等進度滿", "payout.js waitForTaskEnd：每 2 秒看進度；滿了或側邊欄換成別的任務就結束。"],
      ["⑦ 停掉採收", "stopWorkers()：關掉 farming 與 harvest 的背景迴圈。"],
      ["⑧ 等獎金與抽獎", "waitForPayout：至少等 10 秒；餘額和抽獎訊息安靜 20 秒才算發完；最多 3 分鐘。"],
      ["⑨ 私訊收入、回家", "reportResult 算餘額差 → /m 主人 → TASK_HOME_COMMAND 回家 → 回到 ①。"],
    ]);
  },

  boot(box, { stepper }) {
    stepper(box, [
      ["① node index.js", "啟動BOT.bat 檢查 Node、第一次自動 npm install，再執行 index.js。"],
      ["② 讀 tasks.js 並開始監看", "reloadTaskRules() 讀一次；watchTaskRules() 之後存檔就自動更新。"],
      ["③ createBotInstance()", "mineflayer.createBot 連線 → 裝 pathfinder 插件 → 裝側邊欄追蹤 → 裝事件。"],
      ["④ 微軟登入", "auth: 'microsoft'。第一次會在小黑窗給網址和代碼，之後用快取。"],
      ["⑤ spawn", "進到伺服器。斷線前在跑任務或挖土的話自動恢復；否則等主人私訊。"],
      ["⑥ messagestr", "每則聊天：依 CHAT_LOG 印到小黑窗 → handleChatMessage 判斷是不是主人的指令。"],
      ["⑦ end（斷線）", "記下是否要恢復 → 停掉迴圈 → 15 秒後重連，失敗就 30、60…最多 5 分鐘。"],
      ["⑧ 回到 ③", "重連會建立一個全新的 bot 物件，所以每個迴圈都綁在 bot 上、斷線時要先停掉。"],
    ]);
  },
};
