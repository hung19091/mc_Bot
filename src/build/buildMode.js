// 建築模式：讀 Litematica 投影 → 缺材料去材料站拿 → 傳送到藍圖那裡 → 比對現場 → 放方塊（音階盒會順便調音）。
// 和挖土、任務模式互斥（由 commands 切換），但程式上不依賴它們：只用共用的工具（飛行、走路、告示牌箱子、utils）。
//
// 兩種做法：
//   測試（bp test）：做指定個數就停，讓主人驗收
//   全部蓋（bp build）：一輪一輪做到藍圖裡這種方塊全部完成：拿滿材料 → 到工地 → 蓋到材料用完 → 回去拿……
// 每一輪都重新比對現場，所以斷線、死掉、主人幫忙蓋了一些，都能直接接著做。
const config = require('../../config');
const { haltBot, errorMessage, waitForCondition } = require('../core/utils');
const { loadBlueprint, describeBlueprint, posKey } = require('./blueprint');
// materials、site、jobs 用模組物件呼叫（materials.fetchMaterial…），測試才換得掉
const materials = require('./materials');
const { endHover, bodyOverlapsCell } = require('./hover');
const { displayName } = require('./blockNames');
const site = require('./site');
const jobs = require('./jobs');
const spectator = require('./spectator');

const countItem = (bot, name) => materials.countItem(bot, name);

const BUILD_CONFIG = {
    maxFailuresPerCell: 2,    // 同一格失敗這麼多次就跳過，最後列給主人
    progressLogEvery: 50,     // 每做幾個在小黑窗印一次進度
    maxIdleRounds: 2,         // 連續幾輪一個都沒做成就停下（避免一直空轉）
    fullInventory: 64 * 36,   // 不知道還差多少時，材料拿這麼多（實際會被背包空間限制）
    // 被打死：重生後從拿材料、傳送重新開始；短時間死太多次就停下（那裡太危險）
    respawnWaitMs: 15000,
    afterRespawnMs: 3000,
    maxDeaths: 5,
    deathWindowMs: 10 * 60 * 1000,
    // 程式出錯（不是被打死）：等一下自動重新 build，一小時內最多重來幾次
    crashRestartMs: 10000,
    maxCrashRestarts: 3,
    crashWindowMs: 60 * 60 * 1000
};

const state = {
    running: false,
    generation: 0,
    bot: null,
    blueprint: null,
    job: null,       // { kind: 'test'|'build', options }
    progress: '',    // 最近一次進度（bp status 回報用）
    crashes: []      // 全部蓋出錯自動重來的時間
};

function isBuildRunning() {
    return state.running;
}

/** 目前在跑的工作（斷線重連後接著做用）；沒在跑回傳 null。 */
function currentJob() {
    return state.running ? state.job : null;
}

function getBlueprint() {
    return state.blueprint;
}

function getProgress() {
    return state.progress;
}

/** 重新讀 Litematica 設定與藍圖檔。 */
async function reloadBlueprint(keyword = '') {
    const { LITEMATICA_CONFIG_DIR, LITEMATICA_WORLD } = config.BUILD;
    state.blueprint = await loadBlueprint({ configDir: LITEMATICA_CONFIG_DIR, world: LITEMATICA_WORLD, keyword });
    console.log(`📐 [建築] 讀取藍圖：${describeBlueprint(state.blueprint)}`);
    return state.blueprint;
}

/** 直接指定藍圖（測試用；平常由 reloadBlueprint 讀 Litematica）。 */
function useBlueprint(bp) {
    state.blueprint = bp;
}

function setProgress(text) {
    state.progress = text;
    console.log(`📊 [建築] ${text}`);
}

/**
 * 開始一個工作。
 * @param {'test'|'build'} kind
 * @param {{block: string, count?: number, onlyFloating?: boolean}} options
 * @param {(text: string) => void} reply
 */
function startJob(bot, kind, options, reply) {
    if (state.running) return false;
    state.running = true;
    state.bot = bot;
    state.job = { kind, options };
    state.progress = '剛開始';
    const generation = ++state.generation;
    const isActive = () => state.running && state.generation === generation && Boolean(bot.entity);
    const what = kind === 'test' ? `測試${displayName(options.block)} ${options.count} 個` : `全部蓋${displayName(options.block)}`;
    console.log(`🏗️ [建築] 建築模式啟動：${what}${options.onlyFloating ? '（只做懸空的）' : ''}`);
    const run = kind === 'test' ? runTest : runBuild;
    let restart = false;
    run(bot, options, isActive, reply)
        .catch((err) => {
            console.error('❌ [建築] 意外結束：', err);
            if (!isActive()) return;
            restart = kind === 'build' && allowCrashRestart();
            reply(`❌ 建築模式出錯${restart ? `，${BUILD_CONFIG.crashRestartMs / 1000} 秒後重新 build` : '停止'}：${errorMessage(err)}`);
        })
        .finally(() => {
            if (state.generation !== generation) return;
            state.running = false;
            state.bot = null;
            console.log('🏗️ [建築] 建築模式結束。');
            if (!restart) return;
            setTimeout(() => {
                // 這段時間主人下了別的指令（generation 變了）或斷線，就不重來
                if (state.generation === generation && !state.running && bot.entity) startJob(bot, kind, options, reply);
            }, BUILD_CONFIG.crashRestartMs);
        });
    return true;
}

/** 全部蓋出錯時能不能自動重來（一小時內最多 maxCrashRestarts 次）。 */
function allowCrashRestart() {
    const now = Date.now();
    state.crashes = state.crashes.filter((t) => now - t < BUILD_CONFIG.crashWindowMs);
    if (state.crashes.length >= BUILD_CONFIG.maxCrashRestarts) return false;
    state.crashes.push(now);
    return true;
}

/**
 * 監聽死亡：記下來讓全部蓋中斷這一輪、重生後重新開始。短時間死太多次回傳 tooMany。
 * @returns {{died: () => boolean, clear: () => void, tooMany: () => boolean, remove: () => void}}
 */
function watchDeaths(bot, reply) {
    let died = false;
    let deaths = [];
    const onDeath = () => {
        died = true;
        const now = Date.now();
        deaths = deaths.filter((t) => now - t < BUILD_CONFIG.deathWindowMs).concat(now);
        console.log(`💀 [建築] 被打死了（${BUILD_CONFIG.deathWindowMs / 60000} 分鐘內第 ${deaths.length} 次）`);
        if (deaths.length < BUILD_CONFIG.maxDeaths) reply(`💀 被打死了，重生後重新 build（拿材料 → 傳送 → 接著蓋）。`);
    };
    bot.on('death', onDeath);
    return {
        died: () => died,
        clear: () => { died = false; },
        tooMany: () => deaths.length >= BUILD_CONFIG.maxDeaths,
        remove: () => bot.removeListener('death', onDeath)
    };
}

function startTest(bot, options, reply) {
    return startJob(bot, 'test', options, reply);
}

function startBuild(bot, options, reply) {
    return startJob(bot, 'build', options, reply);
}

function stopBuild() {
    if (!state.running) return;
    state.running = false;
    state.generation += 1;
    haltBot(state.bot);
    const bot = state.bot;
    state.bot = null;
    if (bot && bot.entity) endHover(bot).catch(() => { });
    console.log('🛑 [建築] 建築模式已停止。');
}

/**
 * 從 pool 挑下一個：離 BOT 現在位置最近的（站著搆得到就不用飛）。
 * BOT 正站在裡面的格子排最後（落地時常落在還沒放的位置上：底下有方塊、上面是空氣），要先移開才能放。
 */
function takeNearest(bot, pool) {
    const here = bot.entity.position;
    const inside = (t) => (bodyOverlapsCell(here, t.pos) ? 1 : 0);
    pool.sort((a, b) => (inside(a) - inside(b)) || (a.pos.distanceTo(here) - b.pos.distanceTo(here)));
    return pool.shift();
}

/** 身上的材料不夠 wanted 個就去材料站拿。 */
async function ensureMaterial(bot, block, wanted, isActive, reply) {
    const have = countItem(bot, block);
    if (have >= wanted) return { ok: true };
    reply(`身上${displayName(block)} ${have} 個，去材料站拿。`);
    const got = await materials.fetchMaterial(bot, block, wanted - have, isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };
    // 材料站沒貨了：私訊主人補貨（不受 notify 開關影響）；身上還有就先拿去蓋，用完才停
    if (got.restock) reply(`📦 ${got.restock}（身上有 ${countItem(bot, block)} 個${countItem(bot, block) > 0 ? '，先拿去蓋' : ''}）`);
    if (got.ok || countItem(bot, block) > 0) return { ok: true };
    return { ok: false, reason: got.reason };
}

/** 頭上沒戴東西、背包有雕刻過的南瓜就戴上（戴著南瓜不會被終界使者盯上）。 */
async function wearPumpkin(bot) {
    const head = bot.inventory.slots && bot.inventory.slots[5];
    if (head) return;
    const pumpkin = bot.inventory.items().find((it) => it.name === 'carved_pumpkin');
    if (!pumpkin) return;
    try {
        await bot.equip(pumpkin, 'head');
        console.log('🎃 [建築] 戴上南瓜（不會被終界使者盯上）');
    } catch (err) {
        console.log(`⚠️ [建築] 戴南瓜失敗：${errorMessage(err)}`);
    }
}

async function runTest(bot, options, isActive, reply) {
    const { block, count } = options;
    const name = displayName(block);
    const bp = state.blueprint || await reloadBlueprint();
    if (!bp.counts[block]) {
        reply(`藍圖 ${bp.file} 裡沒有${name}。`);
        return;
    }
    reply(`📐 ${bp.file} 原點 (${bp.placement.origin.join(', ')}) ${bp.dimension}，這次做 ${count} 個${name}。`);

    const material = await ensureMaterial(bot, block, count, isActive, reply);
    if (!isActive()) return;
    if (!material.ok) {
        reply(`❌ ${material.reason}`);
        return;
    }
    await wearPumpkin(bot);
    const arrived = await site.arriveAtSite(bot, bp, isActive);
    if (!isActive()) return;
    if (!arrived.ok) {
        reply(`❌ ${arrived.reason}`);
        return;
    }

    const job = jobs.planJob(bot, bp, options);
    console.log(`🔍 [建築] ${job.summary}`);
    const pool = job.pool;
    if (pool.length === 0) {
        reply(`沒有可以做的${name}。${job.summary}`);
        return;
    }

    const done = [];
    const failed = [];
    try {
        for (let n = 0; n < count && pool.length > 0; n++) {
            if (!isActive()) return;
            const target = takeNearest(bot, pool);
            const label = job.label(target);
            const result = await job.buildOne(bot, target, isActive);
            if (!isActive()) return;
            if (!result.ok) {
                failed.push(`${label}：${result.reason}`);
                continue;
            }
            const text = `${label}${result.text}`;
            console.log(`🧱 [建築] ✅ ${text}`);
            done.push(text);
        }
    } finally {
        await endHover(bot); // 中途停下時可能還在飛
    }

    reply(`✅ 測試完成：成功 ${done.length} 個、失敗 ${failed.length} 個，請驗收：`);
    for (const line of done) reply(`✅ ${line}`);
    for (const line of failed) reply(`❌ ${line}`);
}

/**
 * 全部蓋：一輪一輪做到完成。
 *   1. 還有要放的、身上又沒材料了，就去材料站拿滿（第一輪不知道還差多少，也先拿滿）
 *   2. 到工地（第一輪和傳送後確認安全模式）、比對現場
 *   3. 由近到遠做；材料用完、離開工地（死掉、被傳走）就結束這一輪
 *   4. 回報進度，下一輪
 * 同一格失敗 maxFailuresPerCell 次就跳過，全部做完後列出來。
 * 被打死：這一輪中斷，重生後從 1 重新開始（材料掉了會再去拿、傳送後再確認安全模式）。
 */
async function runBuild(bot, options, isActive, reply) {
    const { block } = options;
    const name = displayName(block);
    const bp = state.blueprint || await reloadBlueprint();
    if (!bp.counts[block]) {
        reply(`藍圖 ${bp.file} 裡沒有${name}。`);
        return;
    }
    reply(`🏗️ 開始全部蓋${name}：${bp.file}，原點 (${bp.placement.origin.join(', ')}) ${bp.dimension}。私訊 bp status 看進度、bp stop 停止。`);

    const failures = new Map(); // 格子 → { count, reason, label }
    const isSkipped = (t) => (failures.get(posKey(t.pos.x, t.pos.y, t.pos.z)) || { count: 0 }).count >= BUILD_CONFIG.maxFailuresPerCell;
    let placeLeft = Infinity; // 上一輪比對時還要放幾個（決定拿多少材料）
    let firstRound = true;
    let idleRounds = 0;
    let doneTotal = 0;
    const deaths = watchDeaths(bot, reply);
    try {
        for (let round = 1; isActive(); round++) {
            if (deaths.died()) {
                if (deaths.tooMany()) {
                    reply(`❌ ${BUILD_CONFIG.deathWindowMs / 60000} 分鐘內被打死 ${BUILD_CONFIG.maxDeaths} 次，那裡太危險，先停下來。`);
                    return;
                }
                // 等重生，再從拿材料、傳送重新開始；傳送後一定再確認安全模式
                await waitForCondition(() => Boolean(bot.entity) && bot.health > 0, BUILD_CONFIG.respawnWaitMs, () => !isActive());
                await site.pause(BUILD_CONFIG.afterRespawnMs, isActive);
                if (!isActive()) return;
                deaths.clear();
                firstRound = true;
                idleRounds = 0;
            }
            const keepGoing = await buildRound(round);
            if (!keepGoing) return;
        }
    } finally {
        deaths.remove();
    }

    /** 一輪；回傳 false 代表整個全部蓋結束。 */
    async function buildRound(round) {
        // 0. 上次 /cgm 沒切回來（斷線重連、被打死）就先切回來：觀察者模式拿不了材料、放不了方塊
        if (spectator.isSpectator(bot)) {
            const left = await spectator.leave(bot, isActive);
            if (!isActive()) return false;
            if (!left.ok) {
                reply(`❌ 第 ${round} 輪切不出觀察者模式，停止：${left.reason}`);
                return false;
            }
        }

        // 1. 材料
        if (placeLeft > 0 && countItem(bot, block) === 0) {
            const wanted = Number.isFinite(placeLeft) ? placeLeft : BUILD_CONFIG.fullInventory;
            const material = await ensureMaterial(bot, block, wanted, isActive, reply);
            if (!isActive()) return false;
            if (deaths.died()) return true; // 去拿材料的路上被打死，重來
            if (!material.ok) {
                reply(`❌ 第 ${round} 輪拿不到材料，停止：${material.reason}`);
                return false;
            }
        }

        // 2. 到工地（被打死重生後南瓜要重新戴）
        await wearPumpkin(bot);
        const arrived = await site.arriveAtSite(bot, bp, isActive, { safeMode: firstRound });
        if (!isActive()) return false;
        if (deaths.died()) return true; // 路上被打死，重來
        if (!arrived.ok) {
            reply(`❌ 第 ${round} 輪到不了工地，停止：${arrived.reason}`);
            return false;
        }
        firstRound = false;

        const job = jobs.planJob(bot, bp, options);
        const pool = job.pool.filter((t) => !isSkipped(t));
        placeLeft = pool.filter((t) => t.action === 'place').length;
        console.log(`🔍 [建築] 第 ${round} 輪：${job.summary}`);
        if (pool.length === 0) {
            finishBuild(reply, name, job, failures);
            return false;
        }

        // 3. 由近到遠做
        let doneThisRound = 0;
        let endReason = '這輪能做的都做完了';
        try {
            while (pool.length > 0) {
                if (!isActive()) return false;
                if (deaths.died()) {
                    endReason = '被打死了';
                    break;
                }
                if (!site.isAtSite(bot, bp)) {
                    endReason = `我不在工地了（離藍圖 ${Math.round(site.distanceToSite(bot, bp))} 格，死掉或被傳走？）`;
                    break;
                }
                const target = takeNearest(bot, pool);
                if (target.action === 'place' && countItem(bot, block) === 0) {
                    endReason = `${name}用完了`;
                    break;
                }
                const label = job.label(target);
                const result = await job.buildOne(bot, target, isActive);
                if (!isActive()) return false;
                if (deaths.died()) {
                    endReason = '被打死了';
                    break; // 做到一半被打死，不算這格失敗
                }
                if (!result.ok) {
                    const key = posKey(target.pos.x, target.pos.y, target.pos.z);
                    const count = (failures.get(key) || { count: 0 }).count + 1;
                    failures.set(key, { count, reason: result.reason, label });
                    console.log(`⚠️ [建築] ${label} 失敗（第 ${count} 次）：${result.reason}`);
                    continue;
                }
                doneThisRound += 1;
                doneTotal += 1;
                if (target.action === 'place') placeLeft = Math.max(0, placeLeft - 1);
                console.log(`🧱 [建築] ✅ ${label}${result.text}`);
                if (doneTotal % BUILD_CONFIG.progressLogEvery === 0) {
                    setProgress(`第 ${round} 輪進行中：這次開工已做 ${doneTotal} 個，這輪大約還要放 ${placeLeft} 個，身上剩 ${countItem(bot, block)} 個`);
                }
            }
        } finally {
            await endHover(bot);
        }

        // 4. 回報這一輪（重新比對：主人可能也在蓋）
        const after = jobs.planJob(bot, bp, options);
        const skippedCount = [...failures.values()].filter((f) => f.count >= BUILD_CONFIG.maxFailuresPerCell).length;
        setProgress(`第 ${round} 輪結束（${endReason}）：這輪做了 ${doneThisRound} 個，${name}正確 ${after.done}/${after.total}，`
            + `還要放 ${after.placeLeft} 個，跳過 ${skippedCount} 個，身上剩 ${countItem(bot, block)} 個`);
        reply(`📊 ${state.progress}`);
        placeLeft = after.pool.filter((t) => t.action === 'place' && !isSkipped(t)).length;

        idleRounds = doneThisRound > 0 ? 0 : idleRounds + 1;
        if (idleRounds >= BUILD_CONFIG.maxIdleRounds && !deaths.died()) {
            reply(`❌ 連續 ${idleRounds} 輪一個都沒做成，先停下來。最近的失敗：${lastFailures(failures, 3)}`);
            return false;
        }
        return true;
    }
}

function lastFailures(failures, limit) {
    return [...failures.values()].slice(-limit).map((f) => `${f.label}：${f.reason}`).join('｜') || '沒有';
}

function finishBuild(reply, name, job, failures) {
    const skippedList = [...failures.values()].filter((f) => f.count >= BUILD_CONFIG.maxFailuresPerCell);
    setProgress(`${name}能做的都做完了：正確 ${job.done}/${job.total}。${job.summary}`);
    reply(`✅ ${state.progress}`);
    if (skippedList.length > 0) {
        reply(`⚠️ 跳過 ${skippedList.length} 格（試了 ${BUILD_CONFIG.maxFailuresPerCell} 次都失敗，詳細在小黑窗）：`
            + skippedList.slice(0, 5).map((f) => f.label).join('、') + (skippedList.length > 5 ? '…' : ''));
        for (const f of skippedList) console.log(`⚠️ [建築] 跳過 ${f.label}：${f.reason}`);
    }
}

module.exports = {
    BUILD_CONFIG,
    isBuildRunning,
    currentJob,
    startTest,
    startBuild,
    stopBuild,
    reloadBlueprint,
    getBlueprint,
    useBlueprint,
    getProgress,
    wearPumpkin,
    inspect: (...args) => site.inspect(...args),
    describeInspect: (...args) => site.describeInspect(...args),
    isAtSite: (...args) => site.isAtSite(...args),
    distanceToSite: (...args) => site.distanceToSite(...args)
};
