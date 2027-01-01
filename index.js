// 最先裝：之後所有小黑窗訊息（包含載入套件時印的）都會同時存到 logs/日期.txt
require('./src/core/logFile').installLogFile();
// emoji 亂碼：NBT 字串是 Java 的 modified UTF-8，套件照一般 UTF-8 解，每個 emoji 變成 6 個「�」（要在載入 mineflayer 前裝）
require('./src/core/mutf8').installMutf8Fix();

const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const { safeMovements } = require('./src/core/safeMovements');

// 入口：建立 BOT、安裝事件、斷線重連。私訊指令在 src/commands，挖土在 src/mining，任務在 src/task。
const config = require('./config');
// 控制台同時開兩個 BOT 時，第二個 BOT 用控制台指定的帳號登入（config 的 BOTS），其他設定照 config.js
if (process.env.MC_BOT_USERNAME) config.BOT_OPTIONS.username = process.env.MC_BOT_USERNAME;
// 自己的設定（config.local.js）還沒填好：先列出來；連 BOT 帳號都沒有就沒辦法登入，直接結束
for (const problem of config.CONFIG_PROBLEMS) console.log(`⚠️ [設定] ${problem}`);
if (!config.BOT_OPTIONS.username) {
  console.log('❌ [設定] 沒有 BOT 帳號，沒辦法登入。請先填好 config.local.js（範本：config.local.example.js）再啟動');
  process.exit(1);
}
const fsm = require('./src/mining/fsm');
const taskManager = require('./src/task/taskManager');
const { handleChatMessage, runPanelCommand, announceTaskReload, replyMaster } = require('./src/commands/masterCommands');
const { reloadTaskRules, watchTaskRules } = require('./src/task/taskRules');
const { installSidebarTracker } = require('./src/core/scoreboard');
const { chatToText } = require('./src/core/windowText');
const { installFlightTracker } = require('./src/task/flight');
const { installPlayerInputSync } = require('./src/core/playerInput');
// 沒裝遊戲的電腦（掛機用）：背景從 Mojang 下載物品中文名稱到 cache/（已經有就不動）
require('./src/core/itemNames').prefetchItemNames();
require('./src/core/items').restoreBorrowed(); // 讀回上次關掉前借了還沒還的東西（任務途中重開 BOT）
const { notifyMaster, installChatGuard, isMasterNotifyEnabled } = require('./src/core/utils');
const { installPanelBridge, reportMsaCode } = require('./src/core/panelBridge');
const buildMode = require('./src/build/buildMode');
const testRun = require('./src/task/testRun');
const { installDamageRetreat } = require('./src/core/damageRetreat');
const { installAutoEat } = require('./src/core/autoEat');
const { installKillAura } = require('./src/core/killAura');
const { installNoFall } = require('./src/core/noFall');
const { installDeathLog } = require('./src/core/deathLog');
const { installLagMonitor } = require('./src/core/lagMonitor');
const { installRecipeBook } = require('./src/task/recipeBook');
const { scheduleDailySummary } = require('./src/core/dailySummary');
const attack = require('./src/task/attack');
const makeItem = require('./src/make/makeItem');
const { handleAuthError } = require('./src/core/authHelp');

// 1.20.4 的「震動」粒子（幽匿感測器）封包格式和 minecraft-protocol 對不上，每個都會印一行
// 「Chunk size is … partial packet … world_particles」。粒子只是視覺效果，對 BOT 沒影響，只擋這一種；
// 爆炸封包（例如旋風人的風彈，粒子是 gust）也對不上，整個封包內容印出來一大串：濃縮成一句
//「偵測到附近有爆炸」加座標，10 秒內的連續爆炸只印一次。其他封包讀錯仍照常印出，方便除錯。
const printLog = console.log;
const EXPLOSION_LOG_GAP_MS = 10000;
let lastExplosionLogAt = 0;
console.log = (...args) => {
  const first = args[0];
  if (typeof first === 'string' && first.startsWith('Chunk size is')) {
    if (first.includes('"name":"world_particles"')) return;
    if (first.includes('"name":"explosion"')) {
      if (Date.now() - lastExplosionLogAt < EXPLOSION_LOG_GAP_MS) return;
      lastExplosionLogAt = Date.now();
      const at = first.match(/"x":(-?[\d.]+),"y":(-?[\d.]+),"z":(-?[\d.]+)/);
      printLog(`💥 [爆炸] 偵測到附近有爆炸${at ? `（${at.slice(1).map((v) => Math.floor(Number(v))).join(', ')}）` : ''}`);
      return;
    }
  }
  printLog(...args);
};

// 目前連線中的 bot；tasks.js 自動更新時用它私訊主人（斷線重連會換成新的實例）
let currentBot = null;
let reconnectAttempts = 0;
// 這次程式啟動後是否已經登入過（區分「剛開程式」和「斷線重連」）
let hasLoggedIn = false;
// 斷線時若主循環正在跑，重連後自動恢復
let resumeLoopAfterReconnect = false;
// 斷線時若任務模式正在跑，重連後自動恢復
let resumeTaskAfterReconnect = false;
// 斷線時若建築模式正在全部蓋，重連後接著蓋（每一輪都重新比對現場，從哪裡斷都能接）
let resumeBuildAfterReconnect = null;
// 受傷撤退（config.DAMAGE_RETREAT）；每個 bot 實例各裝一個
let damageRetreat = null;
// 自動吃飯（config.AUTO_EAT）；每個 bot 實例各裝一個
let autoEat = null;
// 常駐殺戮光環（config.KILL_AURA）；每個 bot 實例各裝一個
let killAura = null;
let noFall = null;
// 死亡記錄（logs/死亡/）、LAG 偵測；每個 bot 實例各裝一個
let deathLog = null;
let lagMonitor = null;

/**
 * 受傷撤退用：停下目前在做的事，回傳原本的模式和恢復它的函式（補滿血後呼叫）。
 * @returns {{mode: string, resume?: (bot: import('mineflayer').Bot) => void}}
 */
function pauseActivity() {
  if (taskManager.isTaskLoopRunning()) {
    taskManager.stopTaskLoop();
    return { mode: 'task', resume: (bot) => taskManager.startTaskLoop(bot) };
  }
  if (fsm.state.isLoopRunning) {
    fsm.stopLoop();
    return { mode: 'mining', resume: (bot) => fsm.startLoop(bot) };
  }
  if (buildMode.isBuildRunning()) {
    const job = buildMode.currentJob();
    buildMode.stopBuild();
    // 全部蓋的話補滿再接著蓋（每一輪都重新比對現場）；測試只跑一次，停了就算了
    if (job && job.kind === 'build') {
      return { mode: 'build', resume: (bot) => buildMode.startBuild(bot, job.options, (text) => replyMaster(bot, text)) };
    }
    return { mode: 'build' };
  }
  if (makeItem.isMakeRunning()) {
    const job = makeItem.currentMake();
    makeItem.stopMake();
    // 補滿血再接著做剩下的
    const left = job.count === Infinity ? Infinity : job.count - job.made;
    return { mode: 'make', resume: (bot) => { if (left > 0) makeItem.startMake(bot, job.recipe, left, (text) => replyMaster(bot, text)); } };
  }
  testRun.stopTaskTest();
  return { mode: 'idle' };
}

/**
 * 建立 bot 實例並安裝插件與事件；斷線重連時會再呼叫一次。
 * @returns {import('mineflayer').Bot}
 */
function createBotInstance() {
  // 由控制台啟動時，微軟登入代碼也送到控制台顯示（小黑窗一樣印）
  const options = hasPanel ? { ...config.BOT_OPTIONS, onMsaCode: (data) => reportMsaCode(data) } : config.BOT_OPTIONS;
  const bot = mineflayer.createBot(options);
  currentBot = bot;
  installChatGuard(bot); // 訊息太長只送精簡版（超過 768 bytes 會被踢下線）
  bot.loadPlugin(pathfinder);
  installSidebarTracker(bot);
  installFlightTracker(bot);
  installPlayerInputSync(bot);
  damageRetreat = installDamageRetreat(bot, { pauseActivity });
  // 挖土模式有自己的吃飯步驟、受傷撤退時由撤退流程吃，那時候讓給它們
  autoEat = installAutoEat(bot, {
    canEat: () => !fsm.state.isLoopRunning && !(damageRetreat && damageRetreat.isRetreating())
  });
  // 一邊做事一邊打身邊的敵對生物；任務的定點擊殺在跑時讓給它
  killAura = installKillAura(bot, { canAttack: () => !attack.isAttackRunning() });
  noFall = installNoFall(bot); // 往下掉超過 2 格就跟伺服器說站在地上（防摔傷）
  deathLog = installDeathLog(bot, { getMode: currentMode });
  lagMonitor = installLagMonitor(bot);
  installRecipeBook(bot); // 記下合成書已解鎖的配方（登入時伺服器傳來），合成時讓伺服器一鍵擺材料
  installBotEventHandlers(bot);
  installConfigListenerCleanup(bot);
  return bot;
}

// minecraft-protocol 每次重新進入設定階段（廢土切分流、換伺服器）都掛一次等 select_known_packs／code_of_conduct 的監聽器，
// 這兩種封包 1.20.5 以後才有，1.20.4 的伺服器不會送：監聽器永遠留著，切 10 次以上就跳 MaxListenersExceededWarning。
// 每次重生（切完分流）把這兩個清掉；連線版本 1.20.5 以上就不清（那時是真的要用）。
const UNUSED_CONFIG_PACKETS = ['select_known_packs', 'code_of_conduct'];
function installConfigListenerCleanup(bot) {
  bot.on('spawn', () => {
    try {
      if (bot.registry && bot.registry.version && bot.registry.version['>='] && bot.registry.version['>=']('1.20.5')) return;
      for (const name of UNUSED_CONFIG_PACKETS) bot._client.removeAllListeners(name);
    } catch {
      // 清不掉就算了，只是警告
    }
  });
}

/**
 * 安裝 bot 事件監聽，包含 spawn、私訊指令、錯誤與斷線處理。
 * @param {import('mineflayer').Bot} bot
 */
function installBotEventHandlers(bot) {
  let ended = false; // 這個 bot 已經斷線（end 事件會自己排重連）
  // 換維度時印一行（座標看不出現在在主世界還是地獄）
  let lastDimension = null;
  bot.on('spawn', () => {
    const name = require('./src/task/shared').dimensionName(bot);
    if (name && lastDimension && name !== lastDimension) console.log(`🌍 [系統] 換維度：${lastDimension} → ${name}（${require('./src/task/shared').positionText(bot)}）`);
    if (name) lastDimension = name;
  });
  bot.once('spawn', () => {
    console.log('🤖 [系統] BOT 已經成功進入廢土伺服器！');
    reconnectAttempts = 0;
    bot.pathfinder.setMovements(safeMovements(bot)); // 預設不挖、不墊方塊（原廠設定會亂挖亂放，見 src/core/safeMovements.js）

    // 程式剛啟動的第一次登入照 TASK_AUTO_START 自動進任務模式；斷線重連則恢復斷線前在做的事
    // （主人私訊 stop 停下後斷線，重連也不會自己開始）
    const firstLogin = !hasLoggedIn;
    hasLoggedIn = true;
    if (resumeTaskAfterReconnect || (firstLogin && config.TASK_AUTO_START)) {
      resumeTaskAfterReconnect = false;
      console.log('📋 [系統] 進入任務模式。');
      taskManager.startTaskLoop(bot);
      if (firstLogin) {
        setTimeout(() => {
          if (bot.entity) notifyMaster(bot, 'にゃっはろー！自動開始任務模式（私訊 task 或 stop 可關閉）。');
        }, 3000);
      }
      return;
    }

    if (resumeBuildAfterReconnect) {
      const job = resumeBuildAfterReconnect;
      resumeBuildAfterReconnect = null;
      console.log('🏗️ [系統] 重連成功，接著蓋。');
      // 等一下再開始，剛登入時區塊、背包都還沒送完
      setTimeout(() => {
        if (bot.entity) buildMode.startBuild(bot, job.options, (text) => replyMaster(bot, text));
      }, config.TELEPORT_WAIT_MS);
      return;
    }

    if (resumeLoopAfterReconnect) {
      resumeLoopAfterReconnect = false;
      console.log('🔁 [系統] 重連成功，恢復主循環。');
      fsm.startLoop(bot);
      return;
    }
    console.log(`📡 [系統] 正在等待主人 ${config.MY_MASTER_ID} 的私訊指令...`);
  });

  bot.on('messagestr', (message, position) => {
    const msg = message.trim();
    logChatMessage(msg, position);
    handleChatMessage(bot, msg, position);
  });

  bot.on('error', (err) => {
    if (err.message && err.message.includes('Read error')) return;
    // 拿不到 Java 版角色資料：先查原因（真的沒有 Java 版才刪登入快取，限流、網路問題保留），再重連一次
    // 這時還沒連上伺服器，不一定會有 end 事件，等一下沒等到就自己排重連
    if (handleAuthError(err, config.BOT_OPTIONS.username)) {
      Promise.resolve(handleAuthError.pending).then(() => setTimeout(() => {
        if (ended) return;
        ended = true; // 之後才來的 end 不要再排一次
        scheduleReconnect();
      }, 3000));
      return;
    }
    console.log('❌ [BOT錯誤]：', err);
  });

  bot.on('kicked', (reason) => {
    // 1.20.3+ 的踢出原因是 NBT 文字元件，轉成純文字才看得懂
    let text;
    try {
      text = chatToText(bot, reason);
    } catch (err) {
      text = JSON.stringify(reason);
    }
    console.log(`🚪 [斷線] 被伺服器踢出：${text || JSON.stringify(reason)}`);
  });

  bot.on('end', (reason) => {
    const alreadyScheduled = ended;
    ended = true;
    console.log('🔌 [斷線] 連線結束：', reason);
    if (damageRetreat) {
      // 撤退到一半斷線：原本的模式已經停了，重連後照樣恢復
      const pausedMode = damageRetreat.pausedMode();
      if (pausedMode === 'task') resumeTaskAfterReconnect = true;
      if (pausedMode === 'mining') resumeLoopAfterReconnect = true;
      damageRetreat.remove();
    }
    if (autoEat) autoEat.remove();
    if (killAura) killAura.remove();
    if (noFall) noFall.remove();
    if (deathLog) deathLog.remove();
    if (lagMonitor) lagMonitor.remove();
    // 任務循環綁著舊的 bot，重連後會在新 bot 的 spawn 重新啟動
    if (taskManager.isTaskLoopRunning()) {
      resumeTaskAfterReconnect = true;
      taskManager.stopTaskLoop();
    }
    if (fsm.state.isLoopRunning) {
      resumeLoopAfterReconnect = true;
      fsm.stopLoop();
    }
    // 建築模式：全部蓋的話重連後接著蓋；測試只跑一次，斷了就算了
    const buildJob = buildMode.currentJob();
    if (buildJob && buildJob.kind === 'build') resumeBuildAfterReconnect = buildJob;
    buildMode.stopBuild();
    // 自動合成：斷線就停（箱子操作做到一半不好接），印出做到哪裡
    const make = makeItem.currentMake();
    if (make && makeItem.stopMake()) console.log(`🛑 [合成] 斷線，停下${make.recipe.label}（做了 ${make.made} 個），重連後要再私訊 make`);
    if (!alreadyScheduled) scheduleReconnect();
  });
}

function scheduleReconnect() {
  const delay = Math.min(
    config.RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempts,
    config.RECONNECT_MAX_DELAY_MS
  );
  reconnectAttempts += 1;
  console.log(`⏳ [系統] ${delay / 1000} 秒後嘗試重連（第 ${reconnectAttempts} 次）...`);
  setTimeout(createBotInstance, delay);
}

/**
 * 依 config.CHAT_LOG 把收到的聊天訊息印到小黑窗。
 * @param {string} msg
 * @param {string} position chat / system / game_info
 */
function logChatMessage(msg, position) {
  if (!msg || position === 'game_info') return; // game_info 是快捷欄上方的動作列文字，會洗版

  const mode = config.CHAT_LOG;
  if (mode === 'off') return;
  if (mode === 'related' && !msg.includes(config.MY_MASTER_ID) && !msg.includes(config.BOT_OPTIONS.username)) return;

  console.log(`💬 [聊天:${position}] ${msg}`);
}

/** 目前在做什麼（給控制台顯示）。 */
function currentMode() {
  if (damageRetreat && damageRetreat.isRetreating()) return 'retreat';
  if (fsm.state.isLoopRunning) return 'mining';
  if (taskManager.isTaskLoopRunning()) return 'task';
  if (buildMode.isBuildRunning()) return 'build';
  if (makeItem.isMakeRunning()) return 'make';
  return 'idle';
}

// 由控制台（tools/panel/serve.mjs）啟動時：每秒回報狀態、接收按鈕指令；直接跑 node index.js 時不會裝
const hasPanel = installPanelBridge({
  getBot: () => currentBot,
  getMode: currentMode,
  isNotifyOn: isMasterNotifyEnabled,
  username: config.BOT_OPTIONS.username,
  runCommand: runPanelCommand
});

// 任務規則：啟動時讀一次，之後存檔自動更新（不用重開 BOT）
announceTaskReload(null, reloadTaskRules());
watchTaskRules((result) => announceTaskReload(currentBot, result));

// 每日摘要（logs/每日摘要.txt）：補上還沒摘要的舊日子，之後每天過午夜摘要前一天
scheduleDailySummary();

createBotInstance();
