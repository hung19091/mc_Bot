const mineflayer = require('mineflayer');
const { pathfinder, Movements } = require('mineflayer-pathfinder');

const config = require('./config');
const fsm = require('./fsm');
const taskManager = require('./taskManager');
const { tossAllItems } = require('./items');
const { parseMasterMessage, isMasterTeleportRequest } = require('./chatCommands');
const { installSidebarTracker, readSidebar } = require('./scoreboard');

let reconnectAttempts = 0;
// 斷線時若主循環正在跑，重連後自動恢復
let resumeLoopAfterReconnect = false;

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

    // BOT 登入後自動開啟任務循環；任務需要挖土時透過 fsm 啟動主循環
    taskManager.startTaskLoop(bot, fsm);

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

  bot.on('kicked', (reason) => console.log('🚪 [斷線] 被伺服器踢出：', reason));

  bot.on('end', (reason) => {
    console.log('🔌 [斷線] 連線結束：', reason);
    // 任務循環綁著舊的 bot，重連後會在新 bot 的 spawn 重新啟動
    taskManager.stopTaskLoop();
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
  help: '可用指令：go（開始挖土）、stop（停止）、storage（回倉存物）、throw（停止並丟出身上所有物品）、board（在小黑窗印出側邊欄）'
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
      replyMaster(bot, '收到，準備開始挖土。');
      fsm.startLoop(bot);
      return;

    case 'storage':
      if (!fsm.state.isLoopRunning) {
        fsm.startLoop(bot);
      }
      fsm.requestStorage();
      replyMaster(bot, '收到，準備儲存物品。');
      return;

    case 'stop':
      fsm.stopLoop();
      replyMaster(bot, '收到，已停止工作。');
      return;

    case 'throw':
      throwAllItems(bot);
      return;

    case 'board':
      dumpSidebar(bot);
      return;

    default:
      replyMaster(bot, MASTER_REPLIES.help);
  }
}

createBotInstance();
