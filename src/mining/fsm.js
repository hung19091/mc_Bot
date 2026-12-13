const storage = require('./storage');
const supplies = require('./supplies');
const mining = require('./mining');
const config = require('../../config');
const { hasItem, hasRequiredSupplies, isInventoryFull } = require('../core/items');
const { sleep, withTimeout, haltBot, notifyMaster } = require('../core/utils');

// FSM 協調層參數：只放與狀態決策相關的常數。
const LOOP_CONFIG = {
    tickMs: 500,
    teleportWaitMs: config.TELEPORT_WAIT_MS,
    chunkLoadTimeoutMs: 10000,
    hungryThreshold: 15,
    defaultHealth: 20,
    miningIdleWarningMs: 5000,
    miningIdleRtpMs: 20000,
    miningStuckCheckRadius: 1.5
};

const FSM_STATE = Object.freeze({
    Idle: 'Idle',
    Escape: 'Escape',
    Eat: 'Eat',
    ManualStorage: 'ManualStorage',
    Supply: 'Supply',
    InventoryStorage: 'InventoryStorage',
    EnsureWild: 'EnsureWild',
    Mine: 'Mine'
});

// 全域狀態：由 FSM 統一持有，避免分散在各模組。
const state = {
    bot: null,
    isLoopRunning: false,
    tickTimer: null,
    isTicking: false,
    // 每次取消（stop、死亡、受傷中斷採礦）就 +1，進行中的動作看到編號變了就自行結束
    actionGeneration: 0,
    pendingStorage: false,
    isInWild: false,
    collectErrorCount: 0,
    damageDetected: false,
    lastHealth: LOOP_CONFIG.defaultHealth,
    currentState: FSM_STATE.Idle,
    miningLastPosition: null,
    miningIdleSince: null,
    miningIdleWarningShown: false,
    lastMiningTargetCount: null
};

// 每個 bot 實例只安裝一次感測器（斷線重連會換新的 bot）
const botsWithSensors = new WeakSet();

// Rule Engine：優先權表驅動決策，載入時排序一次。
const rules = [
    { name: FSM_STATE.Escape, priority: 100, condition: () => state.damageDetected, action: runEscape },
    { name: FSM_STATE.Escape, priority: 95, condition: (bot) => shouldRtpForMiningStuck(bot), action: runEscape },
    { name: FSM_STATE.Eat, priority: 90, condition: (bot) => shouldEat(bot), action: runEat },
    { name: FSM_STATE.ManualStorage, priority: 80, condition: () => state.pendingStorage, action: runManualStorage },
    { name: FSM_STATE.Supply, priority: 70, condition: (bot) => !hasRequiredSupplies(bot), action: runSupply },
    { name: FSM_STATE.InventoryStorage, priority: 60, condition: (bot) => isInventoryFull(bot), action: runInventoryStorage },
    { name: FSM_STATE.EnsureWild, priority: 50, condition: () => !state.isInWild, action: runEnsureWild },
    { name: FSM_STATE.Mine, priority: 10, condition: () => true, action: runMine } // fallback
].sort((a, b) => b.priority - a.priority);

/**
 * 建立動作的取消檢查；之後只要 cancelCurrentAction() 被呼叫就會回傳 true。
 * @returns {{isCancelled: () => boolean}}
 */
function createActionContext() {
    const generation = state.actionGeneration;
    return { isCancelled: () => generation !== state.actionGeneration };
}

/**
 * 取消進行中的動作並立即停止尋路與挖掘。
 * @param {import('mineflayer').Bot} [bot]
 */
function cancelCurrentAction(bot) {
    state.actionGeneration += 1;
    haltBot(bot);
}

function readHealth(bot) {
    return typeof bot.health === 'number' ? bot.health : LOOP_CONFIG.defaultHealth;
}

function installBotSensors(bot) {
    if (botsWithSensors.has(bot)) {
        return;
    }
    botsWithSensors.add(bot);
    state.lastHealth = readHealth(bot);

    bot.on('health', () => {
        const currentHealth = readHealth(bot);
        if (state.isLoopRunning && currentHealth < state.lastHealth) {
            console.log(`⚠️ [FSM] 受到傷害！血量: ${state.lastHealth} -> ${currentHealth}`);
            state.damageDetected = true;
            // 採礦中的尋路/挖掘可能要好幾秒，立刻中斷讓 Escape 接手
            if (state.currentState === FSM_STATE.Mine) {
                cancelCurrentAction(bot);
            }
        }
        state.lastHealth = currentHealth;
    });

    bot.on('death', () => {
        if (!state.isLoopRunning) {
            return;
        }
        console.log('💀 [FSM] BOT 死亡，重生後重新補給。');
        notifyMaster(bot, '💀 我死掉了，重生後會重新補給再出發。');
        cancelCurrentAction(bot);
        state.damageDetected = false;
        state.isInWild = false;
        state.collectErrorCount = 0;
        state.lastHealth = LOOP_CONFIG.defaultHealth;
        resetMiningIdleState();
    });
}

function resetMiningIdleState() {
    state.miningLastPosition = null;
    state.miningIdleSince = null;
    state.miningIdleWarningShown = false;
}

function setMiningBaseline(position) {
    state.miningLastPosition = { x: position.x, y: position.y, z: position.z };
    state.miningIdleSince = Date.now();
    state.miningIdleWarningShown = false;
}

function isMiningInWild(bot) {
    return state.isLoopRunning
        && state.isInWild
        && state.currentState === FSM_STATE.Mine
        && Boolean(bot && bot.entity && bot.entity.position);
}

/**
 * 在採礦有實際進展時更新基準點，避免誤判為卡住。
 * @param {import('mineflayer').Bot} bot
 */
function markMiningProgress(bot) {
    if (isMiningInWild(bot)) {
        setMiningBaseline(bot.entity.position);
    }
}

/**
 * 檢查 bot 是否在採礦狀態長時間停滯，超過門檻時回傳 true 供 FSM 觸發 /rtp。
 * @param {import('mineflayer').Bot} bot
 * @returns {boolean}
 */
function shouldRtpForMiningStuck(bot) {
    if (!isMiningInWild(bot)) {
        return false;
    }

    const currentPos = bot.entity.position;
    if (!state.miningLastPosition) {
        setMiningBaseline(currentPos);
        return false;
    }

    const dx = currentPos.x - state.miningLastPosition.x;
    const dy = currentPos.y - state.miningLastPosition.y;
    const dz = currentPos.z - state.miningLastPosition.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    // 有明顯移動就代表還在前進，重設基準點
    if (distance >= LOOP_CONFIG.miningStuckCheckRadius) {
        setMiningBaseline(currentPos);
        return false;
    }

    // 停在原地且上一輪找不到泥土，直接換地點
    if (state.lastMiningTargetCount === 0) {
        console.log('⚠️ [FSM] 區塊內泥土已挖完，執行 /rtp。');
        resetMiningIdleState();
        return true;
    }

    const idleMs = Date.now() - state.miningIdleSince;
    if (idleMs >= LOOP_CONFIG.miningIdleRtpMs) {
        console.log(`⚠️ [FSM] 採礦發呆超過 ${LOOP_CONFIG.miningIdleRtpMs / 1000} 秒，執行 /rtp。`);
        resetMiningIdleState();
        return true;
    }

    if (!state.miningIdleWarningShown && idleMs >= LOOP_CONFIG.miningIdleWarningMs) {
        state.miningIdleWarningShown = true;
        console.log(`⚠️ [FSM] 採礦發呆超過 ${LOOP_CONFIG.miningIdleWarningMs / 1000} 秒，請注意。`);
    }

    return false;
}

function shouldEat(bot) {
    return bot.food <= LOOP_CONFIG.hungryThreshold && hasItem(bot, 'cooked_beef');
}

function buildMiningRuntime(bot, ctx) {
    return {
        state: {
            markMiningProgress: () => markMiningProgress(bot),
            setIsInWild: (isInWild) => {
                state.isInWild = Boolean(isInWild);
            },
            resetCollectErrorCount: () => {
                state.collectErrorCount = 0;
            },
            incrementCollectErrorCount: () => {
                state.collectErrorCount += 1;
                return state.collectErrorCount;
            },
            setTargetCount: (count) => {
                state.lastMiningTargetCount = count;
            },
            shouldInterrupt: () => ctx.isCancelled() || state.damageDetected
        }
    };
}

/**
 * 回報失敗、私訊主人並停止循環。
 */
function failAndStop(bot, message) {
    console.log(`❌ [Action] ${message}，停止循環`);
    notifyMaster(bot, `❌ ${message}，已停止工作。`);
    stopLoop();
}

async function teleport(bot, command) {
    haltBot(bot);
    bot.chat(command);
    await sleep(LOOP_CONFIG.teleportWaitMs);
}

/**
 * 緊急脫困：停止所有動作後 /rtp，傳送完成立即在新地點採礦。
 * @param {import('mineflayer').Bot} bot
 * @param {{isCancelled: () => boolean}} [ctx]
 * @returns {Promise<void>}
 */
async function runEscape(bot, ctx = createActionContext()) {
    console.log('🏃 [Action] 偵測到危機或卡死，準備執行 /rtp...');
    await teleport(bot, config.RTP_COMMAND);
    if (ctx.isCancelled()) {
        return;
    }

    try {
        // 等新地點區塊載入，否則 findBlocks 找不到泥土
        await withTimeout(bot.waitForChunksToLoad(), LOOP_CONFIG.chunkLoadTimeoutMs, 'ChunkLoadTimeout');
    } catch (e) {
        console.log('⚠️ [FSM] 區塊載入等待超時，直接開始採礦');
    }
    if (ctx.isCancelled()) {
        return;
    }

    state.isInWild = true;
    state.damageDetected = false;
    state.collectErrorCount = 0;
    resetMiningIdleState();
    state.currentState = FSM_STATE.Mine;
    console.log('✅ [Action] 隨機傳送完畢，開始在新地點採礦！');
    await mining.runMineStep(bot, buildMiningRuntime(bot, ctx));
}

async function runEat(bot) {
    const steak = bot.inventory.items().find((item) => item.name === 'cooked_beef');
    if (!steak) {
        return;
    }

    console.log(`🍖 [Action] 開始吃肉（飢餓度: ${bot.food}）`);
    haltBot(bot);
    await bot.equip(steak, 'hand');
    await bot.consume();
    console.log(`✅ [Action] 吃完了（飢餓度: ${bot.food}）`);
}

/**
 * 回基地存倉並補給。成功回傳 true；失敗會停止循環；被取消回傳 false。
 */
async function storeAtBase(bot, ctx) {
    await teleport(bot, config.WARP_BASE_COMMAND);
    if (ctx.isCancelled()) {
        return false;
    }

    const stored = await storage.storeAllItemsToSignChest(bot, config.STORAGE_SIGN_KEYWORD, ctx.isCancelled);
    if (ctx.isCancelled()) {
        return false;
    }
    if (!stored) {
        failAndStop(bot, '存倉失敗');
        return false;
    }

    const supplied = await supplies.checkAndSupply(bot, { isCancelled: ctx.isCancelled, skipWarp: true });
    if (ctx.isCancelled()) {
        return false;
    }
    if (!supplied) {
        failAndStop(bot, '補給失敗');
        return false;
    }

    state.isInWild = false;
    state.collectErrorCount = 0;
    return true;
}

async function runManualStorage(bot, ctx) {
    console.log('💾 [Action] 手動存倉中...');
    if (await storeAtBase(bot, ctx)) {
        state.pendingStorage = false;
        console.log('✅ [Action] 存倉完成');
    }
}

async function runInventoryStorage(bot, ctx) {
    console.log('🏠 [Action] 背包滿，回倉存物中...');
    if (await storeAtBase(bot, ctx)) {
        console.log('✅ [Action] 倉儲完成，重新出發');
    }
}

async function runSupply(bot, ctx) {
    console.log('📦 [Action] 補給中...');
    const ready = await supplies.checkAndSupply(bot, { isCancelled: ctx.isCancelled });
    if (ctx.isCancelled()) {
        return;
    }
    if (!ready) {
        failAndStop(bot, '補給失敗');
        return;
    }

    state.isInWild = false;
    console.log('✅ [Action] 補給完成');
}

async function runEnsureWild(bot, ctx) {
    console.log('🌍 [Action] 前往野外中...');
    await teleport(bot, config.RTP_COMMAND);
    if (ctx.isCancelled()) {
        return;
    }

    state.isInWild = true;
    state.collectErrorCount = 0;
    resetMiningIdleState();
    console.log('✅ [Action] 已到達野外');
}

async function runMine(bot, ctx) {
    if (!bot.entity || !bot.entity.position) {
        console.log('⚠️ [FSM] 採礦前沒有有效的 bot 位置，跳過。');
        return;
    }
    await mining.runMineStep(bot, buildMiningRuntime(bot, ctx));
}

function pickRule(bot) {
    for (const rule of rules) {
        try {
            if (rule.condition(bot)) {
                return rule;
            }
        } catch (err) {
            console.log(`⚠️ [FSM] Rule "${rule.name}" condition error:`, err.message);
        }
    }
    return null;
}

async function tickStateMachine(bot) {
    if (!state.isLoopRunning || state.isTicking) {
        return;
    }

    state.isTicking = true;
    const ctx = createActionContext();

    try {
        const rule = pickRule(bot);
        if (!rule) {
            return;
        }

        if (state.currentState !== rule.name) {
            console.log(`\n🔄 [FSM] ${state.currentState} -> ${rule.name} (優先度: ${rule.priority})`);
        }
        state.currentState = rule.name;
        await rule.action(bot, ctx);
    } catch (err) {
        if (!ctx.isCancelled()) {
            console.log('❌ [FSM] Tick error:', err && err.message ? err.message : err);
        }
    } finally {
        state.isTicking = false;
    }
}

/**
 * 請求 FSM 在下一輪 tick 優先執行手動存倉流程。
 */
function requestStorage() {
    state.pendingStorage = true;
}

/**
 * 啟動 FSM 主循環與規則引擎。
 * @param {import('mineflayer').Bot} bot
 */
function startLoop(bot) {
    if (state.isLoopRunning) {
        console.log('⚠️ [FSM] 已在運行中，忽略重複啟動');
        return;
    }

    console.log('\n🎬 [FSM] === 開始主循環 ===');
    state.bot = bot;
    state.isLoopRunning = true;
    state.pendingStorage = false;
    state.isInWild = false;
    state.collectErrorCount = 0;
    state.damageDetected = false;
    state.currentState = FSM_STATE.Idle;
    resetMiningIdleState();

    installBotSensors(bot);

    // 若上一輪的動作還在收尾，isTicking 會擋住新的 tick，直到它結束
    state.tickTimer = setInterval(() => tickStateMachine(bot), LOOP_CONFIG.tickMs);
    tickStateMachine(bot);
}

/**
 * 停止 FSM 主循環，並中斷進行中的動作。
 */
function stopLoop() {
    console.log('\n🛑 [FSM] === 停止主循環 ===');
    state.isLoopRunning = false;
    cancelCurrentAction(state.bot);
    state.pendingStorage = false;
    state.damageDetected = false;
    state.currentState = FSM_STATE.Idle;
    resetMiningIdleState();

    if (state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
    }
}

module.exports = {
    LOOP_CONFIG,
    FSM_STATE,
    state,
    rules,
    pickRule,
    startLoop,
    stopLoop,
    requestStorage,
    shouldRtpForMiningStuck,
    runEscape,
    markMiningProgress
};
