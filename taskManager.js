// 任務模式：讀側邊欄 → 沒任務就蹲下左鍵接取 → 依 tasks.js 執行步驟 → 等進度完成 →
// 等抽獎加碼發完 → 私訊主人賺了多少 → 回家待命，接著接下一個任務。
// 與挖土主循環（fsm）互斥，由 index.js 的 task / go / stop 指令切換。
const { Vec3 } = require('vec3');
const { goals: { GoalBlock }, Movements } = require('mineflayer-pathfinder');

const config = require('./config');
const TASKS = require('./tasks');
const farmingModule = require('./farmingModule');
const harvestModule = require('./harvestModule');
const { readSidebar } = require('./scoreboard');
const { parseTaskSidebar, isSameTask, describeTask, findTaskRule } = require('./taskInfo');
const { windowTitle, listWindowItems, logWindow } = require('./windowText');
const {
    withTimeout,
    waitForCondition,
    haltBot,
    errorMessage,
    notifyMaster,
    fromMinecraftAngles
} = require('./utils');

const TASK_CONFIG = {
    pollMs: 5000,
    acceptAttempts: 3,
    acceptVerifyMs: 6000,          // 點地板後等側邊欄出現任務的時間
    acceptRetryCooldownMs: 60000,  // 連續接不到時，隔多久再試
    stepFailCooldownMs: 60000,     // 步驟失敗（例如走不到）後，隔多久重來
    skipCooldownMs: 20000,
    gotoTimeoutMs: 60000,
    gotoMaxDistance: 100,          // goto 只用來在傳送點附近走位，超過這個距離視為傳送失敗
    gotoThinkTimeoutMs: 15000,     // pathfinder 預設 5 秒算不出路線就放棄，地獄地形複雜，放寬一點
    directWalkMaxDistance: 16,     // 算不出路線時，這個距離內改成直接走過去
    directWalkTimeoutMs: 15000,
    progressPollMs: 2000,
    windowWaitMs: 5000,            // click 步驟等視窗出現的時間
    // 任務完成後等獎金與抽獎加碼入帳：至少等 minMs；餘額與抽獎訊息安靜 quietMs 才算發完；最多等 maxMs
    payout: { minMs: 10000, quietMs: 20000, maxMs: 180000 },
    homeWaitMs: config.TELEPORT_WAIT_MS
};

// 接任務時手上拿的東西：優先空手，沒有空格才拿這些沒有右鍵功能的普通方塊
const PLAIN_BLOCKS = new Set([
    'dirt', 'coarse_dirt', 'grass_block', 'cobblestone', 'stone', 'cobbled_deepslate', 'deepslate',
    'netherrack', 'andesite', 'diorite', 'granite', 'tuff', 'sand', 'gravel', 'sandstone'
]);

// 抽獎期間出現這些字的訊息，代表還在發獎，延後判定
const PAYOUT_ACTIVITY_PATTERN = /抽|獎|加碼/;

const state = {
    running: false,
    bot: null,
    generation: 0,
    lastSkipAt: 0,
    notified: new Set() // 已私訊過的提醒，同一件事不重複洗版
};

function isTaskLoopRunning() {
    return state.running;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @returns {boolean} 是否真的啟動（已在運行時回傳 false）
 */
function startTaskLoop(bot) {
    if (state.running) return false;
    state.running = true;
    state.bot = bot;
    state.notified.clear();
    const generation = ++state.generation;
    const isActive = () => state.running && state.generation === generation;

    console.log('🔄 [任務] 任務模式啟動。');
    runLoop(bot, isActive).catch((err) => console.error('❌ [任務] 循環意外結束：', err));
    return true;
}

function stopTaskLoop() {
    if (!state.running) return;
    state.running = false;
    state.generation += 1;
    stopWorkers();
    haltBot(state.bot);
    state.bot = null;
    console.log('🛑 [任務] 任務模式已停止。');
}

/** 停掉所有背景採收（定點、範圍）。 */
function stopWorkers() {
    farmingModule.stopFarmingLoop();
    harvestModule.stopHarvestLoop();
}

/** 等待指定時間，任務模式停止時立刻結束。 */
function pause(ms, isActive) {
    return waitForCondition(() => !isActive(), ms, () => false, 200);
}

function notifyOnce(bot, key, text) {
    if (state.notified.has(key)) return;
    state.notified.add(key);
    console.log(`📨 [任務] ${text}`);
    notifyMaster(bot, text);
}

function readTask(bot) {
    const sidebar = readSidebar(bot);
    return sidebar ? parseTaskSidebar(sidebar.lines.map((line) => line.text)) : null;
}

async function runLoop(bot, isActive) {
    let lastWaitingLog = '';
    const logWaiting = (key, text) => {
        if (lastWaitingLog === key) return;
        lastWaitingLog = key;
        console.log(text);
    };

    while (isActive()) {
        try {
            const info = readTask(bot);
            if (!info || info.status === 'unknown') {
                logWaiting('unknown', '⏳ [任務] 讀不到側邊欄的任務資訊，等待中...（/info 可以開關側邊欄）');
            } else if (info.status === 'none') {
                logWaiting(`none:${info.taskName}`, `⏳ [任務] 目前不能接任務（${describeTask(info)}），等待中...`);
            } else if (info.status === 'available') {
                lastWaitingLog = '';
                await acceptTask(bot, isActive);
                continue;
            } else {
                await handleActiveTask(bot, info, isActive, logWaiting);
            }
        } catch (err) {
            console.error('❌ [任務] 處理任務時發生錯誤：', errorMessage(err));
            stopWorkers();
            haltBot(bot);
        }
        await pause(TASK_CONFIG.pollMs, isActive);
    }
}

// ---------- 接任務 ----------

/**
 * 切到空手；快捷欄沒空格時改拿普通方塊。
 * @returns {boolean}
 */
function holdEmptyHand(bot) {
    const start = bot.inventory.hotbarStart;
    for (let i = 0; i < 9; i++) {
        if (!bot.inventory.slots[start + i]) {
            bot.setQuickBarSlot(i);
            return true;
        }
    }
    for (let i = 0; i < 9; i++) {
        const item = bot.inventory.slots[start + i];
        if (item && PLAIN_BLOCKS.has(item.name)) {
            bot.setQuickBarSlot(i);
            return true;
        }
    }
    return false;
}

/**
 * 蹲下並左鍵點腳下地板。左鍵 = 送出「開始挖掘」後立刻「取消挖掘」，不會真的把地板挖掉。
 * @returns {Promise<boolean>} 是否有點下去（不代表伺服器有接受）
 */
async function clickFloor(bot) {
    if (!holdEmptyHand(bot)) {
        notifyOnce(bot, 'accept:no-hand', '要接任務，但快捷欄沒有空格，也沒有泥土、圓石這類普通方塊可以拿。');
        return false;
    }

    const floor = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
    // hardness 0 的方塊（花草之類）一按就壞，不能拿來點
    if (!floor || floor.boundingBox !== 'block' || !(floor.hardness > 0)) {
        notifyOnce(bot, 'accept:no-floor', `要接任務，但腳下不是可以點的地板（${floor ? floor.name : '沒有方塊'}）。`);
        return false;
    }

    bot.setControlState('sneak', true);
    try {
        await bot.waitForTicks(2);
        await bot.lookAt(floor.position.offset(0.5, 1, 0.5), true);
        bot._client.write('block_dig', { status: 0, location: floor.position, face: 1 });
        bot.swingArm();
        bot._client.write('block_dig', { status: 1, location: floor.position, face: 1 });
        await bot.waitForTicks(5);
    } finally {
        bot.setControlState('sneak', false);
    }
    console.log(`👆 [任務] 已蹲下左鍵點擊地板（${floor.name}）`);
    return true;
}

async function acceptTask(bot, isActive) {
    console.log('✨ [任務] 目前沒有任務，嘗試接取...');
    for (let attempt = 1; attempt <= TASK_CONFIG.acceptAttempts && isActive(); attempt++) {
        if (!(await clickFloor(bot))) break;

        const accepted = await waitForCondition(
            () => {
                const info = readTask(bot);
                return Boolean(info) && info.status !== 'available';
            },
            TASK_CONFIG.acceptVerifyMs,
            () => !isActive(),
            500
        );
        if (accepted) {
            state.notified.delete('accept:failed');
            state.notified.delete('accept:no-hand');
            state.notified.delete('accept:no-floor');
            const info = readTask(bot);
            console.log(`✅ [任務] 接到任務：${info ? describeTask(info) : '（讀不到）'}`);
            return;
        }
        console.log(`⚠️ [任務] 第 ${attempt} 次點擊後側邊欄沒有變化`);
    }

    if (!isActive()) return;
    notifyOnce(bot, 'accept:failed', '接不到任務，之後每分鐘再試一次。');
    await pause(TASK_CONFIG.acceptRetryCooldownMs, isActive);
}

// ---------- 執行任務 ----------

async function handleActiveTask(bot, info, isActive, logWaiting) {
    const rule = findTaskRule(TASKS, info);
    const label = describeTask(info);

    if (!rule) {
        notifyOnce(bot, `unknown:${info.taskName}|${info.targetName}`,
            `遇到還沒設定的任務：${label}。請加到 tasks.js，或手動 /qskip。`);
        return;
    }

    if (rule.skip) {
        if (Date.now() - state.lastSkipAt > TASK_CONFIG.skipCooldownMs) {
            console.log(`⏭️ [任務] 設定為跳過：${label}，執行 /qskip`);
            bot.chat('/qskip');
            state.lastSkipAt = Date.now();
        }
        return;
    }

    if (rule.idle) {
        logWaiting(`idle:${label}`, `💤 [任務] 設定為原地等待：${label}`);
        return;
    }

    // 剛完成的任務可能還在側邊欄停留一下，不要重跑步驟
    if (info.total && info.progress >= info.total) {
        logWaiting(`full:${label}`, `⏳ [任務] 進度已滿，等待側邊欄更新：${label}`);
        return;
    }

    console.log(`📋 [任務] 開始執行：${label}`);
    try {
        await runSteps(bot, rule.steps || [], isActive);
    } catch (err) {
        stopWorkers();
        haltBot(bot);
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow); // 重試時重新打開選單
        if (!isActive()) return;
        notifyOnce(bot, `step-failed:${label}`, `任務步驟失敗：${errorMessage(err)}，1 分鐘後重試。`);
        await pause(TASK_CONFIG.stepFailCooldownMs, isActive);
        return;
    }
    if (!isActive()) return;

    const ending = await waitForTaskEnd(bot, info, isActive);
    stopWorkers();
    haltBot(bot);
    if (!ending || !isActive()) return;

    console.log('🎰 [任務] 任務結束，等待獎金與抽獎加碼入帳...');
    const endEmeralds = await waitForPayout(bot, isActive);
    if (!isActive()) return;

    reportResult(bot, ending.last, ending.baselineEmeralds, endEmeralds);
    state.notified.delete(`step-failed:${label}`);

    console.log(`🏠 [任務] 回家待命：${config.TASK_HOME_COMMAND}`);
    bot.chat(config.TASK_HOME_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, isActive);
}

async function runSteps(bot, steps, isActive) {
    // 指令可能跳出選單視窗，整個印出來，方便設定 click 步驟
    const onWindowOpen = (window) => logWindow(bot, window, '任務步驟');
    bot.on('windowOpen', onWindowOpen);
    try {
        await runStepList(bot, steps, isActive);
    } finally {
        bot.removeListener('windowOpen', onWindowOpen);
    }
}

function positionText(bot) {
    const { x, y, z } = bot.entity.position;
    return `(${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)})`;
}

async function runStepList(bot, steps, isActive) {
    let standAt = null;
    for (const step of steps) {
        if (!isActive()) return;

        if (step.cmd) {
            console.log(`💬 [任務步驟] 送出：${step.cmd}（目前在 ${positionText(bot)}）`);
            bot.chat(step.cmd);
        } else if (step.goto) {
            await goToBlock(bot, step.goto, isActive);
            standAt = step.goto;
            if (step.face) await face(bot, step.face);
        } else if (step.face) {
            await face(bot, step.face);
        } else if (step.click !== undefined) {
            await clickWindowItem(bot, step.click, isActive);
        } else if (step.farm) {
            if (!farmingModule.startFarmingLoop(bot, step.farm, { at: step.at, standAt })) {
                throw new Error(`farm 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.harvest) {
            const options = { blocks: step.harvest, radius: step.radius, mature: step.mature, notOn: step.notOn };
            if (!harvestModule.startHarvestLoop(bot, options)) {
                throw new Error(`harvest 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.wait === undefined) {
            throw new Error(`看不懂的步驟：${JSON.stringify(step)}`);
        }

        if (step.wait) await pause(step.wait * 1000, isActive);
        if (!isActive()) return;
        if (step.cmd) console.log(`📍 [任務步驟] 指令後位置：${positionText(bot)}`);
    }
}

async function goToBlock(bot, [x, y, z], isActive) {
    const here = bot.entity.position;
    const hereText = `(${Math.floor(here.x)}, ${Math.floor(here.y)}, ${Math.floor(here.z)})`;
    const distance = Math.round(here.distanceTo(new Vec3(x + 0.5, y, z + 0.5)));
    console.log(`🚶 [任務步驟] 從 ${hereText} 走到 (${x}, ${y}, ${z})，距離 ${distance} 格`);

    // 太遠代表前面的傳送沒成功，路徑也算不出來，直接回報位置比較好查
    if (distance > TASK_CONFIG.gotoMaxDistance) {
        throw new Error(`目前在 ${hereText}，離目標還有 ${distance} 格，前面的傳送可能沒成功`);
    }

    checkStandable(bot, x, y, z);

    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.canOpenDoors = true; // 走位常要穿過門或柵欄門
    bot.pathfinder.setMovements(movements);
    const previousThinkTimeout = bot.pathfinder.thinkTimeout;
    bot.pathfinder.thinkTimeout = TASK_CONFIG.gotoThinkTimeoutMs;
    let pathError = null;
    try {
        await withTimeout(bot.pathfinder.goto(new GoalBlock(x, y, z)), TASK_CONFIG.gotoTimeoutMs, 'GotoTimeout');
    } catch (err) {
        haltBot(bot);
        pathError = err;
    } finally {
        bot.pathfinder.thinkTimeout = previousThinkTimeout;
        bot.pathfinder.setMovements(new Movements(bot));
    }

    if (pathError) {
        if (!isActive()) return;
        // pathfinder 上樓梯要「跳」，樓梯上方有天花板時會判定沒路；近距離改成直接走過去，物理引擎會自動踏上樓梯
        const remaining = horizontalDistance(bot, x, z);
        const reached = remaining <= TASK_CONFIG.directWalkMaxDistance
            && await walkStraightTo(bot, x, y, z, isActive);
        if (!reached) {
            throw new Error(`從 ${hereText} 走不到 (${x}, ${y}, ${z})，停在 ${positionText(bot)}：${errorMessage(pathError)}`);
        }
    }
    await centerOnBlock(bot, x, z, isActive);
}

/**
 * goto 的座標是「腳所在的那格」。常見錯誤是填成腳下方塊（F3 的 Targeted Block），
 * 目標格變成實心方塊，pathfinder 只會回 No path。區塊已載入時先檢查，給看得懂的錯誤。
 */
function checkStandable(bot, x, y, z) {
    const feet = bot.blockAt(new Vec3(x, y, z));
    const head = bot.blockAt(new Vec3(x, y + 1, z));
    const ground = bot.blockAt(new Vec3(x, y - 1, z));
    if (!feet || !head || !ground) return; // 區塊還沒載入，交給 pathfinder

    const isSolid = (block) => block.boundingBox === 'block';
    if (isSolid(feet)) {
        throw new Error(`目標 (${x}, ${y}, ${z}) 是實心方塊（${feet.name}），座標要填腳站的那格，可以試 y = ${y + 1}，或站上去私訊 here`);
    }
    if (isSolid(head)) {
        throw new Error(`目標 (${x}, ${y}, ${z}) 頭上是 ${head.name}，站不進去`);
    }
    if (ground.name === 'air' || ground.name === 'cave_air') {
        console.log(`⚠️ [任務步驟] 目標 (${x}, ${y}, ${z}) 腳下是空氣，確認座標是否正確`);
    }
}

function horizontalDistance(bot, x, z) {
    const position = bot.entity.position;
    return Math.hypot(x + 0.5 - position.x, z + 0.5 - position.z);
}

/**
 * 面向目標直接往前走：樓梯、半磚由物理引擎自動踏上，卡住時跳一下。
 * @returns {Promise<boolean>} 是否走到目標那一格
 */
async function walkStraightTo(bot, x, y, z, isActive) {
    console.log(`🚶 [任務步驟] 算不出路線，改為直接走向 (${x}, ${y}, ${z})`);
    const deadline = Date.now() + TASK_CONFIG.directWalkTimeoutMs;
    let lastPosition = bot.entity.position.clone();
    let stuckTicks = 0;

    try {
        while (isActive() && Date.now() < deadline) {
            const position = bot.entity.position;
            const dx = x + 0.5 - position.x;
            const dz = z + 0.5 - position.z;
            if (Math.hypot(dx, dz) < 0.4 && Math.abs(position.y - y) < 1) {
                return true;
            }

            await bot.look(Math.atan2(-dx, -dz), 0, true);
            bot.setControlState('forward', true);

            // 每 tick 幾乎沒前進，就是被擋住了，跳一下
            stuckTicks = position.distanceTo(lastPosition) < 0.02 ? stuckTicks + 1 : 0;
            bot.setControlState('jump', stuckTicks >= 5);
            lastPosition = position.clone();
            await bot.waitForTicks(1);
        }
        return false;
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
    }
}

/** pathfinder 只保證站在那一格，這裡蹲著小步走到正中央。 */
async function centerOnBlock(bot, x, z, isActive) {
    const target = new Vec3(x + 0.5, 0, z + 0.5);
    bot.setControlState('sneak', true);
    try {
        for (let i = 0; i < 40 && isActive(); i++) {
            const position = bot.entity.position;
            const dx = target.x - position.x;
            const dz = target.z - position.z;
            if (Math.hypot(dx, dz) < 0.15) break;
            await bot.look(Math.atan2(-dx, -dz), bot.entity.pitch, true);
            bot.setControlState('forward', true);
            await bot.waitForTicks(1);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
}

/**
 * 點選目前開啟視窗裡的一格。target 是數字就點那個槽位；是文字就點名稱或說明包含這段字的第一格。
 */
async function clickWindowItem(bot, target, isActive) {
    const opened = await waitForCondition(() => Boolean(bot.currentWindow), TASK_CONFIG.windowWaitMs, () => !isActive(), 100);
    if (!isActive()) return;
    if (!opened) throw new Error(`要點「${target}」，但沒有開啟的視窗`);

    const window = bot.currentWindow;
    const items = listWindowItems(bot, window);
    const found = typeof target === 'number'
        ? items.find((entry) => entry.slot === target)
        : items.find((entry) => [entry.name, ...entry.lore].some((text) => text.includes(target)));
    if (!found) throw new Error(`視窗「${windowTitle(bot, window)}」裡找不到「${target}」`);

    console.log(`👆 [任務步驟] 點選槽 ${found.slot}：${found.name}`);
    await bot.clickWindow(found.slot, 0, 0);
}

async function face(bot, [yawDeg, pitchDeg]) {
    const { yaw, pitch } = fromMinecraftAngles(yawDeg, pitchDeg);
    await bot.look(yaw, pitch, true);
    console.log(`🧭 [任務步驟] 面向 ${yawDeg} / ${pitchDeg}`);
}

/**
 * 等到進度滿，或側邊欄換成別的任務／尚無任務。
 * @returns {Promise<{last: object, baselineEmeralds: number|null}|null>}
 *   last：任務結束前最後一次看到的資訊；
 *   baselineEmeralds：進度還沒滿時最後看到的餘額（本金可能和進度滿同時入帳，所以不用 last 的餘額）；
 *   被停止時回傳 null
 */
async function waitForTaskEnd(bot, startInfo, isActive) {
    let last = startInfo;
    let baselineEmeralds = startInfo.emeralds;
    console.log(`⏳ [任務] 等待完成：${describeTask(startInfo)}`);

    while (isActive()) {
        const info = readTask(bot);
        if (info && info.status === 'active' && isSameTask(info, startInfo)) {
            if (info.progress !== last.progress) {
                console.log(`📈 [任務] 進度 ${info.progress} / ${info.total}`);
            }
            last = info;
            if (info.total && info.progress >= info.total) return { last, baselineEmeralds };
            if (info.emeralds !== null) baselineEmeralds = info.emeralds;
        } else if (info && info.status !== 'unknown') {
            return { last, baselineEmeralds };
        }
        await pause(TASK_CONFIG.progressPollMs, isActive);
    }
    return null;
}

/**
 * 等綠寶石餘額和抽獎訊息都安靜下來，回傳最後的餘額。
 * 期間把聊天裡的抽獎訊息、標題、開啟的視窗印出來，方便之後確認抽獎格式。
 */
async function waitForPayout(bot, isActive) {
    const { minMs, quietMs, maxMs } = TASK_CONFIG.payout;
    const startedAt = Date.now();
    let lastActivityAt = startedAt;
    let lastEmeralds = readTask(bot)?.emeralds ?? null;

    const onMessage = (message) => {
        if (PAYOUT_ACTIVITY_PATTERN.test(message)) lastActivityAt = Date.now();
    };
    const onTitle = (text, type) => {
        console.log(`🎰 [抽獎] 標題(${type})：${text}`);
        lastActivityAt = Date.now();
    };
    const onWindowOpen = (window) => {
        logWindow(bot, window, '抽獎');
        lastActivityAt = Date.now();
    };
    bot.on('messagestr', onMessage);
    bot.on('title', onTitle);
    bot.on('windowOpen', onWindowOpen);

    try {
        while (isActive()) {
            const now = Date.now();
            const emeralds = readTask(bot)?.emeralds ?? null;
            if (emeralds !== null && emeralds !== lastEmeralds) {
                console.log(`💰 [任務] 綠寶石餘額 ${lastEmeralds?.toLocaleString() ?? '?'} → ${emeralds.toLocaleString()}`);
                lastEmeralds = emeralds;
                lastActivityAt = now;
            }
            const elapsed = now - startedAt;
            if (elapsed >= maxMs) break;
            if (elapsed >= minMs && now - lastActivityAt >= quietMs) break;
            await pause(1000, isActive);
        }
    } finally {
        bot.removeListener('messagestr', onMessage);
        bot.removeListener('title', onTitle);
        bot.removeListener('windowOpen', onWindowOpen);
    }
    return lastEmeralds;
}

function reportResult(bot, lastInfo, startEmeralds, endEmeralds) {
    const name = lastInfo.taskName;
    if (startEmeralds === null || endEmeralds === null) {
        notifyMaster(bot, `任務 ${name} 結束了，但讀不到綠寶石餘額，無法計算收入。`);
        return;
    }

    const earned = endEmeralds - startEmeralds;
    if (earned <= 0) {
        notifyMaster(bot, `任務 ${name} 結束了，但綠寶石沒有增加（可能逾期或被跳過）。`);
        return;
    }

    const reward = lastInfo.reward;
    const detail = reward && earned >= reward
        ? `（本金 ${reward.toLocaleString()}＋加碼 ${(earned - reward).toLocaleString()}）`
        : '';
    notifyMaster(bot, `✅ 任務 ${name} 完成，綠寶石 +${earned.toLocaleString()}${detail}，餘額 ${endEmeralds.toLocaleString()}。`);
}

module.exports = { startTaskLoop, stopTaskLoop, isTaskLoopRunning, TASK_CONFIG };
