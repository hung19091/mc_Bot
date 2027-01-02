// 主人私訊指令的處理：go、stop、storage、throw、board、task、here、reload、sethome、test、warp、payme、notify、bp。
// 指令格式的解析在 chatCommands.js；新增指令時兩邊都要加。
const config = require('../../config');
const fsm = require('../mining/fsm');
const taskManager = require('../task/taskManager');
const { tossAllItems } = require('../core/items');
const { readSidebar } = require('../core/scoreboard');
const { toMinecraftAngles, setMasterNotify, isMasterNotifyEnabled, notifyMaster, chatToMaster, isMasterAccount } = require('../core/utils');
const { reloadTaskRules, describeReload } = require('../task/taskRules');
const { parseMasterMessage, parseCommandText, isMasterTeleportRequest } = require('./chatCommands');
const { setHome } = require('./homes');
const testRun = require('../task/testRun');
const { getTaskRules } = require('../task/taskRules');
const { positionText } = require('../task/shared');
const store = require('../task/store'); // 用 store.storeAtBase 呼叫，測試才換得掉
const { testBlink } = require('../core/blink');
const { setupFromCorner, sortQueue, sortCheck, autoSetup, takeFromStorage, settings: sortSettings } = require('../sort/sortItems');
const { fetchItem, findStored } = require('../sort/fetch');
const sortMap = require('../sort/sortMap');
const { zhName } = require('../core/itemNames');
const { scanStands } = require('../scan/standScan');
const { readTask } = require('../task/shared');
const buildMode = require('../build/buildMode');
const { handleBuildCommand } = require('../build/buildCommands');
const makeItem = require('../make/makeItem');
const spectator = require('../build/spectator');
const idleSpot = require('../task/idleSpot');

const HELP_SHORT = '可用指令：go、stop、storage、throw、board、task、here、reload、sethome、test、wp、payme、notify、bp、make、tptest、sortsetup、sortqueue、sortcheck、fetch、倉庫拿、standscan（各指令說明見小黑窗）';
const HELP_TEXT = '可用指令：go（開始挖土）、stop（停止）、storage（回倉存物；挖土中存完繼續挖，任務中存完繼續任務，其他時候存完待命）、throw（停止並丟出身上所有物品）、board（在小黑窗印出側邊欄）、task（開關任務模式）、here（印出你目前位置的 goto 設定）、reload（重新讀取 tasks.js）、sethome [名稱]（在 BOT 目前位置設定 home，回傳名稱當任務傳送點）、test 關鍵字 [秒數]（照 tasks.js 試跑一次，預設 60 秒後回家）、wp 名稱（停下工作並執行 /warp 名稱）、payme 數字（執行 /pay 主人 數字，轉帳給主人）、notify [on|off]（開關 BOT 主動私訊你，預設關閉）、bp（建築模式，單打 bp 看用法）、make 物品 [數量]（到合成區拿材料自動合成，放進成品箱；物品打中文全名或英文 ID，例如 make 中繼器 256、make 發射器 64、make 儲物箱 64；不寫數量做到材料用完；材料不對會回覆缺什麼）、tptest（瞬移測試：往旁邊 5 格瞬移再回來，看伺服器准不准，成功才在 config.local.js 寫 BLINK: true，分類倉儲和建築移動都會瞬移）、sortsetup [一排幾個] [幾排]（分類倉儲懶人設定：在倉庫角落用綠寶石方塊排一個 L，長邊＝一排箱子延伸的方向、短邊＝換排的方向，BOT 傳送過去自己算起點、方向、量空地決定放幾個；後面的數字可以限制最多用幾個）、sortqueue（分類倉儲佇列區：到倉儲區把「佇列區」箱子裡的雜物一趟一趟搬出來分類，裝了東西的界伏盒會拆開或整盒放好，清完私訊你；任務中做完繼續任務）、sortcheck（倉庫檢查：敲掉箱子上多出來的告示牌、補貼漏掉的告示牌、撿回地上的界伏盒、之前擋住現在空了的格子重新開放）、倉庫拿 物品 [數量]（也可以打 stake：BOT 自己去地下倉儲拿，散裝不夠會開只裝這種物品的界伏盒，拿到帶在身上，下次存倉收回去；沒寫數量拿 64 個，跟任務缺料時拿東西是同一套）、fetch 物品（取物：BOT 到倉儲區那種物品的箱子前面，/tpahere 把你拉過去，你到了它回基地；物品打中文名或英文 ID）、standscan [半徑]（掃描附近的盔甲座和展示實體：位置、頭身手腳角度、頭上戴什麼、隱形縮小，存成 scans 資料夾的 JSON，回覆數量和用到的方塊；預設半徑 32 格，只讀不動東西，工作中也能用）';

function replyMaster(bot, text) {
  console.log(`↩️ [回覆主人] ${text}`); // 控制台和小黑窗也看得到回覆
  chatToMaster(bot, text); // 太長只送精簡版：超過 768 bytes 會被伺服器踢下線
}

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

// storage 指令（沒在挖土時）回基地存倉的編號：主人又下了別的指令就換號，存到一半的那次停下、不接回任務
let storeRun = 0;

/**
 * 沒開任務模式時，其他工作（sortqueue、sortcheck、倉庫拿、storage、fetch、make）做完：去待機點閒置。
 * 主人 stop、wp、throw、bp test、試跑結束不去（主人要 BOT 停在那裡）。
 */
function idleAfterJob(bot, label) {
  if (!bot.entity || taskManager.isTaskLoopRunning() || fsm.state.isLoopRunning || buildMode.isBuildRunning() || makeItem.isMakeRunning()) return;
  const run = storeRun;
  const isActive = () => storeRun === run && Boolean(bot.entity) && !taskManager.isTaskLoopRunning() && !fsm.state.isLoopRunning && !buildMode.isBuildRunning();
  idleSpot.goIdle(bot, isActive, `${label}做完`).catch((err) => console.error('❌ [閒置] 去待機點出錯：', err));
}

// 全部蓋結束後「回基地、等一下自動開始任務模式」的計時器；主人下了會動到工作的指令就取消
let afterBuildTimer = null;
// 不會動到工作的指令（查詢、設定），不取消上面的計時器
const PASSIVE_COMMANDS = new Set(['board', 'here', 'notify', 'reload', 'payme', 'sethome', 'standscan']);

function cancelAfterBuild(reason) {
  if (!afterBuildTimer) return;
  clearTimeout(afterBuildTimer);
  afterBuildTimer = null;
  console.log(`⏹️ [建築] 取消「自動開始任務模式」：${reason}`);
}

/**
 * 全部蓋自己結束（蓋完、出錯、缺料停下…）：回基地，等一下自動開始任務模式。
 * 測試（bp test）結束不動，讓主人驗收；主人 stop、斷線不會走到這裡（建築模式不通知）。
 * @param {import('mineflayer').Bot} bot
 */
function afterBuildEnded(bot, kind) {
  const settings = config.BUILD.AFTER_BUILD;
  if (kind !== 'build' || !settings || !bot.entity) return;
  cancelAfterBuild('又結束了一次');
  if (settings.warpBase && !spectator.isSpectator(bot)) {
    console.log(`🏠 [建築] 全部蓋結束，回基地：${config.WARP_BASE_COMMAND}`);
    bot.chat(config.WARP_BASE_COMMAND);
  } else if (settings.warpBase) {
    // 還在觀察者模式：先切回來再回基地（在牆裡切回來會窒息）；切不回來就不傳送
    spectator.leaveBeforeSwitch(bot, '全部蓋結束要回基地').then((left) => {
      if (!left.ok || !bot.entity) {
        replyMaster(bot, `❌ 建築結束了，但還在觀察者模式、切不回來（${left.reason}），先不回基地。`);
        return;
      }
      console.log(`🏠 [建築] 全部蓋結束，回基地：${config.WARP_BASE_COMMAND}`);
      bot.chat(config.WARP_BASE_COMMAND);
    }).catch((err) => console.error('❌ [觀察者] 切回來時出錯：', err));
  }
  const seconds = Math.round(settings.taskDelayMs / 1000);
  replyMaster(bot, `🏠 建築模式結束${settings.warpBase ? '，回基地' : ''}，${seconds} 秒後自動開始任務模式（這段時間私訊 stop 或其他指令就取消）。`);
  const storeAtSchedule = storeRun;
  afterBuildTimer = setTimeout(() => {
    afterBuildTimer = null;
    if (!bot.entity) return;
    const busy = taskManager.isTaskLoopRunning() || fsm.state.isLoopRunning || buildMode.isBuildRunning() || storeRun !== storeAtSchedule;
    if (busy) {
      console.log('⏹️ [建築] 已經在做別的事，不自動開始任務模式');
      return;
    }
    console.log('📋 [建築] 建築模式結束後待機完畢，自動開始任務模式');
    taskManager.startTaskLoop(bot);
    replyMaster(bot, '📋 自動開始任務模式（私訊 task 或 stop 可關閉）。');
  }, settings.taskDelayMs);
  if (afterBuildTimer.unref) afterBuildTimer.unref(); // 不因為這個計時器讓程式關不掉
  if (typeof bot.once === 'function') bot.once('end', () => cancelAfterBuild('斷線'));
}

buildMode.onJobEnded(({ bot, kind }) => afterBuildEnded(bot, kind));

/** 挖土、任務、建築互斥：切到其他工作前先關掉任務模式（含試跑）與建築模式，也取消進行中的 storage 存倉。 */
function stopTaskMode() {
  storeRun += 1;
  if (makeItem.stopMake()) console.log('🛑 [合成] 已停止。');
  if (taskManager.isTaskLoopRunning()) taskManager.stopTaskLoop();
  testRun.stopTaskTest();
  buildMode.stopBuild();
}

/** 建築模式開工前：停掉挖土、任務（含試跑）、存倉，不動建築模式自己。 */
function stopModesForBuild() {
  storeRun += 1;
  cancelAfterBuild('建築模式要用 BOT（開工、bp check 去工地）');
  if (makeItem.stopMake()) console.log('🛑 [合成] 已停止。');
  if (taskManager.isTaskLoopRunning()) taskManager.stopTaskLoop();
  testRun.stopTaskTest();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
}

/**
 * storage 指令：挖土中就照舊插隊存倉（存完繼續挖）；沒在挖土就停下手邊的任務、回基地存倉，
 * 原本在任務模式的話存完重新開始任務模式（從讀側邊欄、第一步重來），不會開始挖土。
 * @param {import('mineflayer').Bot} bot
 */
async function storeNow(bot) {
  if (fsm.state.isLoopRunning) {
    fsm.requestStorage();
    replyMaster(bot, '收到，準備儲存物品，存完繼續挖土。');
    return;
  }
  const resumeTask = taskManager.isTaskLoopRunning();
  stopTaskMode();
  const run = storeRun;
  const isActive = () => storeRun === run && Boolean(bot.entity);
  replyMaster(bot, resumeTask ? '收到，先回基地存倉，存完繼續任務。' : '收到，回基地存倉。');
  const stored = await store.storeAtBase(bot, isActive);
  if (!isActive()) return; // 中途主人下了別的指令（或斷線），照新的指令走
  if (resumeTask) {
    taskManager.startTaskLoop(bot);
    replyMaster(bot, stored ? '✅ 存倉完成，繼續任務模式。' : '⚠️ 存倉沒有完成，先繼續任務模式。');
  } else {
    replyMaster(bot, stored ? '✅ 存倉完成，去待機點待命。' : '⚠️ 存倉沒有完成。');
    idleAfterJob(bot, 'storage');
  }
}

/**
 * sortqueue 指令：停下手邊的工作，到倉儲區把佇列區的雜物分類完。原本在任務模式的話做完繼續任務。
 * @param {import('mineflayer').Bot} bot
 */
async function sortQueueNow(bot) {
  // 這台電腦還沒有倉庫設定：先自動 sortsetup 一次（換電腦時）
  if (!(await autoSetup(bot, () => Boolean(bot.entity)))) {
    replyMaster(bot, '還沒設定分類倉儲（先在倉庫角落排 L 再私訊 sortsetup）。');
    return;
  }
  const resumeTask = taskManager.isTaskLoopRunning();
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  const run = storeRun;
  const isActive = () => storeRun === run && Boolean(bot.entity);
  replyMaster(bot, '收到，去倉儲區分類佇列區的東西。');
  const result = await sortQueue(bot, isActive);
  if (!isActive()) return;
  const text = result.summary || (result.ok ? '✅ 佇列區分類完成。' : `⚠️ 佇列區分類沒做完：${result.reason}`);
  replyMaster(bot, text);
  if (resumeTask) {
    taskManager.startTaskLoop(bot);
    replyMaster(bot, '繼續任務模式。');
  } else {
    idleAfterJob(bot, '佇列區分類');
  }
}

/**
 * 分類倉儲的工作（sortcheck…）：停下手邊的事去做，做完回覆結果；原本在任務模式的話做完繼續任務。
 * @param {import('mineflayer').Bot} bot
 * @param {string} label
 * @param {(bot: any, isActive: () => boolean) => Promise<{ok: boolean, reason?: string, summary?: string}>} job
 */
async function sortJobNow(bot, label, job) {
  // 這台電腦還沒有倉庫設定：先自動 sortsetup 一次（換電腦時）
  if (!(await autoSetup(bot, () => Boolean(bot.entity)))) {
    replyMaster(bot, '還沒設定分類倉儲（先在倉庫角落排 L 再私訊 sortsetup）。');
    return;
  }
  const resumeTask = taskManager.isTaskLoopRunning();
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  const run = storeRun;
  const isActive = () => storeRun === run && Boolean(bot.entity);
  replyMaster(bot, `收到，去倉儲區做${label}。`);
  const result = await job(bot, isActive);
  if (!isActive()) return;
  replyMaster(bot, result.summary || (result.ok ? `✅ ${label}完成。` : `⚠️ ${label}沒做完：${result.reason}`));
  if (resumeTask) {
    taskManager.startTaskLoop(bot);
    replyMaster(bot, '繼續任務模式。');
  } else {
    idleAfterJob(bot, label);
  }
}

/**
 * 「倉庫拿 物品 [數量]」的參數：最後一個是數字就當數量（沒寫拿一組 64）。
 * @returns {{query: string, amount: number}}
 */
function parseStorageTake(args) {
  const match = /^(.+?)(?:\s+(\d+))?$/.exec(String(args || '').trim());
  if (!match) return { query: '', amount: 64 };
  const amount = match[2] ? parseInt(match[2], 10) : 64;
  return { query: match[1].trim(), amount: amount > 0 ? amount : 64 };
}

/**
 * 倉庫拿指令：跟任務缺料時同一套（sortItems.takeFromStorage）去地下倉儲拿，散裝不夠就開只裝這種物品的界伏盒，
 * 拿到的帶在身上（下次存倉會收回去）。用來在遊戲裡手動驗證任務取物。
 * @param {import('mineflayer').Bot} bot
 * @param {string} args 「物品 [數量]」，物品打中文名或英文 ID
 */
async function storageTakeNow(bot, args) {
  const { query, amount } = parseStorageTake(args);
  if (!(await autoSetup(bot, () => Boolean(bot.entity)))) {
    replyMaster(bot, '還沒設定分類倉儲，沒有倉儲清單可以找。');
    return;
  }
  let found;
  try {
    found = findStored(sortMap.loadMap(sortMap.mapPath(sortSettings())).items, query, bot.registry);
  } catch (err) {
    found = { error: err.message };
  }
  if (found.error) {
    replyMaster(bot, `⚠️ ${found.error}`);
    return;
  }
  const label = `倉庫拿${zhName(found.name)}×${amount}`;
  await sortJobNow(bot, label, async (b, isActive) => {
    const result = await takeFromStorage(b, found.name, amount, isActive);
    if (!result.ok) return result;
    const short = result.got < amount ? `（要 ${amount} 個，倉庫只拿得到這些）` : '';
    return { ok: true, summary: `✅ 從倉庫拿了 ${zhName(found.name)}×${result.got}${short}，帶在身上（下次存倉會收回去）。` };
  });
}

/**
 * fetch 指令：停下手邊的工作，到倉儲區那種物品的箱子前面，/tpahere 拉主人過去，主人到了回基地待命。
 * 原本在任務模式的話做完繼續任務。
 * @param {import('mineflayer').Bot} bot
 * @param {string} query 物品中文名或英文 ID
 */
async function fetchNow(bot, query) {
  // 這台電腦還沒有倉庫設定：先自動 sortsetup 一次（換電腦時）
  if (!(await autoSetup(bot, () => Boolean(bot.entity)))) {
    replyMaster(bot, '還沒設定分類倉儲，沒有倉儲清單可以找。');
    return;
  }
  const resumeTask = taskManager.isTaskLoopRunning();
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  const run = storeRun;
  const isActive = () => storeRun === run && Boolean(bot.entity);
  replyMaster(bot, `收到，去倉儲區找「${query}」。`);
  const result = await fetchItem(bot, query, isActive, (text) => replyMaster(bot, text));
  if (!isActive()) return;
  replyMaster(bot, result.ok ? `✅ 帶 ${result.target} 到 ${result.label} 的箱子了，我回去待命。` : `⚠️ 取物沒成功：${result.reason}`);
  if (resumeTask) {
    taskManager.startTaskLoop(bot);
    replyMaster(bot, '繼續任務模式。');
  } else {
    idleAfterJob(bot, '取物');
  }
}

/**
 * make 指令：停下手邊的工作，到合成站拿材料、合成、放成品箱。原本在任務模式的話做完繼續任務。
 * @param {import('mineflayer').Bot} bot
 * @param {string} args 例如「中繼器 256」
 */
function startMakeJob(bot, args) {
  const parsed = makeItem.parseMakeArgs(args, bot.registry);
  if (parsed.error) {
    replyMaster(bot, parsed.error);
    return;
  }
  const resumeTask = taskManager.isTaskLoopRunning();
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  const onDone = resumeTask ? () => {
    if (!bot.entity || taskManager.isTaskLoopRunning()) return;
    taskManager.startTaskLoop(bot);
    replyMaster(bot, '繼續任務模式。');
  } : () => idleAfterJob(bot, '合成');
  const target = makeItem.startMake(bot, parsed.recipe, parsed.count, (text) => replyMaster(bot, text), { onDone });
  replyMaster(bot, `收到，開始做${parsed.recipe.label}：${target}${resumeTask ? '，做完繼續任務模式' : ''}。`);
}

const WARP_NAME_PATTERN = /^[A-Za-z0-9_\-.]{1,32}$/;

/**
 * wp 指令（私訊 wp 名稱）：先停掉挖土、任務模式與試跑（不然傳走後它們會亂走），再送 /warp 名稱，傳送完回報位置。
 * @param {import('mineflayer').Bot} bot
 * @param {string} name
 */
function warpTo(bot, name) {
  if (!name) {
    replyMaster(bot, '用法：wp 名稱，例如 wp 玩家名稱_2。');
    return;
  }
  if (!WARP_NAME_PATTERN.test(name)) {
    replyMaster(bot, `傳送點名稱只能用英文、數字、底線：${name}`);
    return;
  }
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();
  const before = positionText(bot);
  console.log(`🌀 [warp] 主人要求傳送：/warp ${name}（目前在 ${before}）`);
  bot.chat(`/warp ${name}`);
  setTimeout(() => {
    if (!bot.entity) return;
    replyMaster(bot, `🌀 已送出 /warp ${name}，原本在 ${before}，現在在 ${positionText(bot)}（已停止工作）。`);
  }, config.TELEPORT_WAIT_MS);
}

const PAY_CONFIG = {
  watchMs: 3000,       // 送出 /pay 後收集伺服器回覆、等餘額更新的時間
  maxMessages: 5
};
// 伺服器回覆裡出現這些字就當作轉帳失敗
const PAY_FAIL_PATTERN = /失敗|不足|不夠|無法|錯誤|不能|找不到|不存在|沒有|未知|格式|用法|冷卻|invalid|unknown|not enough|insufficient|error|usage/i;

/**
 * payme 指令（私訊 payme 數字）：送 /pay 主人 數字 轉帳給主人。之後 3 秒內收集伺服器回覆，
 * 並比對側邊欄綠寶石餘額；回覆像錯誤訊息、或餘額沒減少又沒有回覆，就在小黑窗印出錯誤並私訊主人。
 * @param {import('mineflayer').Bot} bot
 * @param {string} amountText
 * @returns {Promise<{ok: boolean|null, messages: string[]}|null>} 用法錯誤時回傳 null；ok 為 null 代表無法判斷
 */
async function payMaster(bot, amountText) {
  if (!/^\d+$/.test(amountText || '') || Number(amountText) <= 0 || !Number.isSafeInteger(Number(amountText))) {
    replyMaster(bot, `用法：payme 數字（大於 0 的整數，不要逗號），例如 payme 10000。${amountText ? `看不懂：${amountText}` : ''}`);
    return null;
  }
  const amount = Number(amountText);
  const balance = () => {
    try {
      return readTask(bot)?.emeralds ?? null;
    } catch {
      return null;
    }
  };
  const before = balance();
  const messages = [];
  const onMessage = (text, position) => {
    const line = String(text).trim();
    if (!line || position === 'chat' || messages.length >= PAY_CONFIG.maxMessages) return;
    if (/^\[(?:你|您) -> /.test(line)) return; // 自己的私訊回顯
    messages.push(line);
  };
  if (typeof bot.on === 'function') bot.on('messagestr', onMessage);
  const command = `/pay ${config.MY_MASTER_ID} ${amount}`;
  console.log(`💸 [payme] 主人要求轉帳：${command}（綠寶石餘額 ${before ?? '讀不到'}）`);
  try {
    bot.chat(command);
    await new Promise((resolve) => setTimeout(resolve, PAY_CONFIG.watchMs));
  } finally {
    if (typeof bot.removeListener === 'function') bot.removeListener('messagestr', onMessage);
  }

  const after = balance();
  const reply = messages.length ? messages.join('｜') : '伺服器沒說什麼';
  const failedText = messages.find((line) => PAY_FAIL_PATTERN.test(line));
  const dropped = before !== null && after !== null ? before - after : null;
  let ok;
  if (failedText) ok = false;
  else if (dropped !== null) ok = dropped > 0;
  else ok = messages.length ? null : false;

  const balanceText = dropped !== null ? `餘額 ${before.toLocaleString()} → ${after.toLocaleString()}` : '讀不到餘額';
  if (ok === false) {
    console.log(`❌ [payme] 轉帳 ${amount} 失敗：${reply}（${balanceText}）`);
    replyMaster(bot, `❌ 轉帳 ${amount} 失敗：${failedText || reply}（${balanceText}）`);
  } else if (ok) {
    console.log(`✅ [payme] 已轉帳 ${amount} 給 ${config.MY_MASTER_ID}：${reply}（${balanceText}）`);
    replyMaster(bot, `✅ 已轉帳 ${amount}（${balanceText}）`);
  } else {
    console.log(`❔ [payme] 送出 ${command}，看不出成功沒：${reply}（${balanceText}）`);
    replyMaster(bot, `❔ 已送出 /pay ${amount}，看不出成功沒：${reply}`);
  }
  return { ok, messages };
}

/**
 * test 指令：「關鍵字 [秒數]」找 tasks.js 的規則試跑。最後一段是數字就當秒數。
 * @param {import('mineflayer').Bot} bot
 * @param {string} args
 */
function startTaskTest(bot, args) {
  if (!args) {
    replyMaster(bot, '用法：test 關鍵字 [秒數]，例如 test 甜莓 30（沒寫秒數就跑 60 秒）。');
    return;
  }
  const parts = args.split(/\s+/);
  const hasSeconds = parts.length > 1 && /^\d+$/.test(parts[parts.length - 1]);
  const keyword = (hasSeconds ? parts.slice(0, -1) : parts).join(' ');
  const seconds = testRun.resolveSeconds(hasSeconds ? parts[parts.length - 1] : '');

  const rules = testRun.findTestRules(getTaskRules(), keyword);
  if (rules.length === 0) {
    replyMaster(bot, `tasks.js 裡找不到有步驟、match 含「${keyword}」的規則。`);
    return;
  }
  stopTaskMode();
  if (fsm.state.isLoopRunning) fsm.stopLoop();

  const rule = rules[0];
  const others = rules.length > 1 ? `（另有 ${rules.length - 1} 條也符合，用第一條；要試別條請打完整一點）` : '';
  replyMaster(bot, `🧪 開始試跑「${[].concat(rule.match).join(' + ')}」${seconds} 秒${others}，私訊 stop 可中止。`);
  testRun.runTaskTest(bot, rule, seconds, (text) => replyMaster(bot, text))
    .catch((err) => console.error('❌ [試跑]', err));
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
  buildMode.stopBuild();
  storeRun += 1; // 存倉到一半就改成直接進任務模式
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
 * tasks.js 重新讀取後的回報：小黑窗印出全部錯誤，私訊主人摘要。存檔自動更新與 reload 指令共用。
 * @param {import('mineflayer').Bot|null} bot 還沒登入時只印小黑窗
 * @param {{ok: boolean, count: number, errors: string[], warnings?: string[]}} result
 */
function announceTaskReload(bot, result, isReply = false) {
  if (result.ok) {
    console.log(`📋 [任務規則] 已重新讀取 tasks.js，共 ${result.count} 條。`);
    for (const warning of result.warnings || []) console.log(`⚠️ [任務規則] ${warning}`);
    taskManager.resetTaskNotices();
  } else {
    console.log(`❌ [任務規則] tasks.js 有錯，繼續用舊規則（${result.count} 條）：`);
    for (const error of result.errors) console.log(`    - ${error}`);
  }
  // 私訊 reload 是回覆指令一定回；存檔自動重讀是主動通知，受 notify 開關管
  if (bot && bot.entity) (isReply ? replyMaster : notifyMaster)(bot, describeReload(result));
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

/**
 * 處理一則聊天訊息：主人的傳送請求自動同意；主人的私訊指令照指令執行；其他訊息不理。
 * @param {import('mineflayer').Bot} bot
 * @param {string} msg
 * @param {string} position chat / system / game_info
 */
function handleChatMessage(bot, msg, position) {
  // 主人送 /tpa 或 /tpahere 時自動同意
  if (isMasterTeleportRequest(msg, position, config.MY_MASTER_ID)) {
    console.log('🌀 [指令] 主人傳送請求，自動同意。');
    bot.chat('/tpaccept');
    return;
  }

  // BOT 就是主人帳號：「主人私訊」其實是自己送給自己的（回覆的回顯），不能當指令，不然會無限循環。
  // 這個 BOT 只能用控制台下指令
  if (isMasterAccount(bot)) return;
  const parsed = parseMasterMessage(msg, position, config.MY_MASTER_ID);
  if (!parsed) return;

  console.log(`📨 [指令] 主人私訊：${parsed.text}`);
  runCommand(bot, parsed);
}

/**
 * 控制台按鈕／輸入框送來的指令：跟主人私訊走同一套流程（回覆一樣私訊主人，也印在小黑窗）。
 * @param {import('mineflayer').Bot} bot
 * @param {string} text 例如 'go'、'payme 100'
 */
function runPanelCommand(bot, text) {
  const parsed = parseCommandText(text);
  if (!parsed.text) return;
  console.log(`🖥️ [控制台] 指令：${parsed.text}`);
  runCommand(bot, parsed);
}

/** 只是查詢、設定，不會動到工作的指令（bp status／check／wrong 只是查詢）。 */
function isPassiveCommand(parsed) {
  // bp check、bp wrong 不算：下了通常接著要蓋（12/31 22:30 建築結束後下 bp check，60 秒一到任務模式照樣開始、BOT 被 /warp 帶走）
  return PASSIVE_COMMANDS.has(parsed.command) || (parsed.command === 'bp' && /^(status|ts|分流|air|空中)(\s|$)/i.test(String(parsed.args || '').trim()));
}

/** 執行解析好的指令（私訊和控制台共用）。 */
function runCommand(bot, parsed) {
  // 主人下了會動到工作的指令，就不自動開始任務模式
  if (!isPassiveCommand(parsed)) cancelAfterBuild(`主人私訊 ${parsed.text}`);

  // 會換工作的指令，在觀察者模式（/cgm 穿牆中）要先切回來再做：
  // 先停下建築的移動（不然它還在穿牆飛）→ 就地安全切回來 → 才停模式、傳送、開始新工作。
  // 以前先停模式、/warp 回基地才切回來，在牆裡切回生存模式窒息。
  if (parsed.command && !isPassiveCommand(parsed) && spectator.isSpectator(bot)) {
    buildMode.stopBuild();
    spectator.leaveBeforeSwitch(bot, `主人下了 ${parsed.text}`).then((left) => {
      if (!left.ok) {
        replyMaster(bot, `❌ 還在觀察者模式、切不回來（${left.reason}），先不執行 ${parsed.text}，免得傳送後卡在牆裡。`);
        return;
      }
      dispatchCommand(bot, parsed);
    }).catch((err) => console.error('❌ [觀察者] 切回來時出錯：', err));
    return;
  }
  dispatchCommand(bot, parsed);
}

function dispatchCommand(bot, parsed) {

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
      storeNow(bot).catch((err) => console.error('❌ [storage]', err));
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

    case 'reload':
      announceTaskReload(bot, reloadTaskRules(), true);
      return;

    case 'test':
      startTaskTest(bot, parsed.args);
      return;

    case 'warp':
      warpTo(bot, parsed.args);
      return;

    case 'notify': {
      const enabled = parsed.args === 'on' ? true : parsed.args === 'off' ? false : !isMasterNotifyEnabled();
      setMasterNotify(enabled);
      console.log(`${enabled ? '🔔' : '🔕'} [指令] 主動私訊主人：${enabled ? '開啟' : '關閉'}`);
      replyMaster(bot, enabled ? '已開啟主動私訊（失敗提醒、上線、卡住跳過…會私訊你）。' : '已關閉主動私訊，只會回覆你的指令；提醒只印在小黑窗與記錄檔。');
      return;
    }

    case 'payme':
      payMaster(bot, parsed.args).catch((err) => console.error('❌ [payme]', err));
      return;

    case 'bp':
      handleBuildCommand(bot, parsed.args, { reply: (text) => replyMaster(bot, text), stopOtherModes: stopModesForBuild })
        .catch((err) => console.error('❌ [bp]', err));
      return;

    case 'make':
      startMakeJob(bot, parsed.args);
      return;

    case 'tptest':
      // 瞬移測試：原地往旁邊 5 格瞬移再回來，看伺服器擋不擋（請在空曠平地測）
      if (taskManager.isTaskLoopRunning() || fsm.state.isLoopRunning || makeItem.isMakeRunning()) {
        replyMaster(bot, '正在工作中，先 stop 再 tptest（瞬移會跟走路打架）。');
        return;
      }
      testBlink(bot)
        .then((text) => { console.log(`🧪 [瞬移] ${text}`); replyMaster(bot, text); })
        .catch((err) => console.error('❌ [tptest]', err));
      return;

    case 'sortsetup': {
      // 分類倉儲懶人設定：傳送到倉儲區找 L 型標記，算出格子設定記進倉儲清單
      if (taskManager.isTaskLoopRunning() || fsm.state.isLoopRunning || makeItem.isMakeRunning()) {
        replyMaster(bot, '正在工作中，先 stop 再 sortsetup。');
        return;
      }
      const [perRow, rows] = String(parsed.args || '').split(/\s+/).map((n) => parseInt(n, 10));
      setupFromCorner(bot, () => true, { perRow, rows })
        .then((text) => { console.log(`📐 [sortsetup] ${text}`); replyMaster(bot, text); })
        .catch((err) => console.error('❌ [sortsetup]', err));
      return;
    }

    case 'fetch':
      fetchNow(bot, parsed.args).catch((err) => console.error('❌ [fetch]', err));
      return;

    case 'stake':
      storageTakeNow(bot, parsed.args).catch((err) => console.error('❌ [倉庫拿]', err));
      return;

    case 'sortcheck':
      sortJobNow(bot, '倉庫檢查', sortCheck).catch((err) => console.error('❌ [sortcheck]', err));
      return;

    case 'sortqueue':
      sortQueueNow(bot).catch((err) => console.error('❌ [sortqueue]', err));
      return;

    case 'standscan':
      // 掃描附近盔甲座／展示實體存檔（只讀資料，不動東西，工作中也能用）
      try {
        const text = scanStands(bot, parsed.args);
        console.log(text);
        replyMaster(bot, text);
      } catch (err) {
        console.error('❌ [standscan]', err);
        replyMaster(bot, `掃描失敗：${err.message}`);
      }
      return;

    case 'sethome':
      setHome(bot, parsed.args, (text) => replyMaster(bot, text))
        .catch((err) => console.error('❌ [sethome]', err));
      return;

    default:
      console.log(`📖 [指令說明] ${HELP_TEXT}`);
      replyMaster(bot, HELP_SHORT);
  }
}

module.exports = { parseStorageTake, handleChatMessage, runPanelCommand, replyMaster, announceTaskReload, storeNow, payMaster, PAY_CONFIG, afterBuildEnded, cancelAfterBuild, isPassiveCommand };
