const mineflayer = require('mineflayer');
const { pathfinder, Movements } = require('mineflayer-pathfinder');

const config = require('./config');
const fsm = require('./fsm');
const taskManager = require('./taskManager');
const { tossAllItems } = require('./items');
const { parseMasterMessage, isMasterTeleportRequest } = require('./chatCommands');
const { installSidebarTracker, readSidebar } = require('./scoreboard');
const { toMinecraftAngles } = require('./utils');
const { chatToText } = require('./windowText');

let reconnectAttempts = 0;
// 斷線時若主循環正在跑，重連後自動恢復
let resumeLoopAfterReconnect = false;
// 斷線時若任務模式正在跑，重連後自動恢復
let resumeTaskAfterReconnect = false;

/**
 * 建立 bot 實例並安裝插件與事件；斷線重連時會再呼叫一次。
 * @returns {import('mineflayer').Bot}
 */
function createBotInstance() {
  const bot = mineflayer.createBot(config.BOT_OPTIONS);
  bot.loadPlugin(pathfinder);
  installSidebarTracker(bot);
  installBotEventHandlers(bot);
  return bot;
}

/**
 * 安裝 bot 事件監聽，包含 spawn、私訊指令、錯誤與斷線處理。
 * @param {import('mineflayer').Bot} bot
 */
function installBotEventHandlers(bot) {
  bot.once('spawn', () => {
    console.log('🤖 [系統] BOT 已經成功進入廢土伺服器！');
    reconnectAttempts = 0;
    bot.pathfinder.setMovements(new Movements(bot));

    if (resumeTaskAfterReconnect || config.TASK_AUTO_START) {
      resumeTaskAfterReconnect = false;
      console.log('📋 [系統] 進入任務模式。');
      taskManager.startTaskLoop(bot);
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
    console.log('🔌 [斷線] 連線結束：', reason);
    // 任務循環綁著舊的 bot，重連後會在新 bot 的 spawn 重新啟動
    if (taskManager.isTaskLoopRunning()) {
      resumeTaskAfterReconnect = true;
      taskManager.stopTaskLoop();
    }
    if (fsm.state.isLoopRunning) {
      resumeLoopAfterReconnect = true;
      fsm.stopLoop();
    }
    scheduleReconnect();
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

const MASTER_REPLIES = {
  help: '可用指令：go（開始挖土）、stop（停止）、storage（回倉存物）、throw（停止並丟出身上所有物品）、board（在小黑窗印出側邊欄）、task（開關任務模式）、here（印出你目前位置的 goto 設定）'
};

/**
 * 把側邊欄每一行原文照畫面順序印到小黑窗，用來收集任務格式。
 * @param {import('mineflayer').Bot} bot
 */
function dumpSidebar(bot) {
  const sidebar = readSidebar(bot);
  if (!sidebar) {
    console.log('📋 [側邊欄] 目前沒有側邊欄。');
    replyMaster(bot, '目前讀不到側邊欄。');
    return;
  }

  console.log(`📋 [側邊欄] ===== ${sidebar.title} =====`);
  for (const { score, text } of sidebar.lines) {
    console.log(`  ${String(score).padStart(2)} | ${text}`);
  }
  console.log('📋 [側邊欄] ===== 結束 =====');

  const taskLines = sidebar.lines
    .map(line => line.text)
    .filter(text => /^(任務|目標)/.test(text.replace(/^[^一-龥]+/, '')));
  replyMaster(bot, taskLines.length > 0
    ? `側邊欄已印在小黑窗。${taskLines.join(' ｜ ')}`
    : `側邊欄已印在小黑窗（共 ${sidebar.lines.length} 行）。`);
}

function replyMaster(bot, text) {
  bot.chat(`/m ${config.MY_MASTER_ID} ${text}`);
}

/** 挖土和任務互斥：切到其他工作前先關掉任務模式。 */
function stopTaskMode() {
  if (taskManager.isTaskLoopRunning()) taskManager.stopTaskLoop();
}

/**
 * task 指令：沒在跑就進入任務模式（會先停掉挖土），在跑就關掉。
 * @param {import('mineflayer').Bot} bot
 */
function toggleTaskMode(bot) {
  if (taskManager.isTaskLoopRunning()) {
    taskManager.stopTaskLoop();
    replyMaster(bot, '收到，已關閉任務模式。');
    return;
  }
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  taskManager.startTaskLoop(bot);
  replyMaster(bot, '收到，進入任務模式：自動接任務、做完回報並回家待命。再私訊 task 或 stop 可關閉。');
}

/**
 * here 指令：讀主人目前的位置與面向，印出可以直接貼進 tasks.js 的 goto 設定。
 * @param {import('mineflayer').Bot} bot
 */
function reportMasterSpot(bot) {
  const master = bot.players[config.MY_MASTER_ID] && bot.players[config.MY_MASTER_ID].entity;
  if (!master) {
    replyMaster(bot, '看不到你，請站到我附近再私訊 here。');
    return;
  }

  const position = master.position.floored();
  const { yaw, pitch } = toMinecraftAngles(master.yaw, master.pitch);
  const snippet = `{ goto: [${position.x}, ${position.y}, ${position.z}], face: [${yaw}, ${pitch}] },`;
  console.log(`📍 [here] 可以直接貼進 tasks.js 的 steps：\n    ${snippet}`);
  replyMaster(bot, `已印在小黑窗：${snippet}`);
}

/**
 * 停止工作並丟出身上所有物品。必須先停止循環，否則 BOT 會立刻因為缺工具跑去補給。
 * @param {import('mineflayer').Bot} bot
 */
async function throwAllItems(bot) {
  if (fsm.state.isLoopRunning) {
    fsm.stopLoop();
  }
  replyMaster(bot, '收到，停止工作並丟出身上所有物品。');

  try {
    const { tossed, remaining } = await tossAllItems(bot);
    replyMaster(bot, remaining === 0
      ? `🗑️ 已丟出 ${tossed} 疊物品，身上清空了。`
      : `⚠️ 丟出 ${tossed} 疊，還有 ${remaining} 疊丟不掉。`);
  } catch (err) {
    console.error('❌ [丟棄錯誤]', err);
    replyMaster(bot, '❌ 丟棄物品時發生錯誤。');
  }
}

function handleChatMessage(bot, msg, position) {
  // 主人送 /tpa 或 /tpahere 時自動同意
  if (isMasterTeleportRequest(msg, position, config.MY_MASTER_ID)) {
    console.log('🌀 [指令] 主人傳送請求，自動同意。');
    bot.chat('/tpaccept');
    return;
  }

  const parsed = parseMasterMessage(msg, position, config.MY_MASTER_ID);
  if (!parsed) return;

  console.log(`📨 [指令] 主人私訊：${parsed.text}`);

  switch (parsed.command) {
    case 'go':
      if (fsm.state.isLoopRunning) {
        replyMaster(bot, '我已經在執行中了。');
        return;
      }
      stopTaskMode();
      replyMaster(bot, '收到，準備開始挖土。');
      fsm.startLoop(bot);
      return;

    case 'storage':
      stopTaskMode();
      if (!fsm.state.isLoopRunning) {
        fsm.startLoop(bot);
      }
      fsm.requestStorage();
      replyMaster(bot, '收到，準備儲存物品。');
      return;

    case 'stop':
      stopTaskMode();
      fsm.stopLoop();
      replyMaster(bot, '收到，已停止工作。');
      return;

    case 'throw':
      stopTaskMode();
      throwAllItems(bot);
      return;

    case 'board':
      dumpSidebar(bot);
      return;

    case 'task':
      toggleTaskMode(bot);
      return;

    case 'here':
      reportMasterSpot(bot);
      return;

    default:
      replyMaster(bot, MASTER_REPLIES.help);
  }
}

createBotInstance();
