// 建築模式：讀 Litematica 投影 → 缺材料去材料站拿 → 傳送到藍圖那裡 → 比對現場 → 放方塊（音階盒會順便調音）。
// 和挖土、任務模式互斥（由 commands 切換），但程式上不依賴它們：只用共用的工具（飛行、走路、告示牌箱子、utils）。
//
// 兩種做法：
//   測試（bp test）：做指定個數就停，讓主人驗收
//   全部蓋（bp build）：一輪一輪做到藍圖裡這些方塊全部完成（可以好幾種一起）：拿材料 → 到工地 → 蓋到身上的材料都用完 → 回去拿……
//                      缺貨的材料先跳過、蓋其他的，每趟回材料站都再試一次
// 每一輪都重新比對現場，所以斷線、死掉、主人幫忙蓋了一些，都能直接接著做。
const config = require('../../config');
const { haltBot, errorMessage, waitForCondition } = require('../core/utils');
const path = require('path');
const { loadBlueprint, loadFromPlacement, describeBlueprint, posKey } = require('./blueprint');
// materials、site、jobs 用模組物件呼叫（materials.fetchMaterial…），測試才換得掉
const materials = require('./materials');
const { endHover, bodyOverlapsCell } = require('./hover');
const { displayName, isBuildable, itemForBlock, NOTE_BLOCK, WATER, isCreativeOnly, genericInfo } = require('./blockNames');
const site = require('./site');
const jobs = require('./jobs');
const spectator = require('./spectator');
const wrongBlocks = require('./wrongBlocks');
const { canFly } = require('../task/flight');
const { readFlightTime, isFlightTimeEmpty, describeFlightTime } = require('../core/flightTime');

// 傳方塊名稱就好：紅石粉在身上是 redstone 物品，這裡會換算
const countItem = (bot, block) => materials.countItem(bot, itemForBlock(block));

const BUILD_CONFIG = {
    maxFailuresPerCell: 2,    // 同一格失敗這麼多次就跳過，最後列給主人
    progressLogEvery: 50,     // 每做幾個在小黑窗印一次進度
    maxIdleRounds: 2,         // 連續幾輪一個都沒做成就停下（避免一直空轉）
    // 飛行時間用完就結束建築、回去做任務：因為不能飛而失敗時看側邊欄「領地飛行 0 天 0/2,520秒」；
    // 讀不到側邊欄才改成連續這麼多格因為不能飛而失敗（中間一格都沒做成）就算用完。
    // 1/2 01:48 飛行時間用完，每格都「飛不過去、走也走不到」，偶爾走得到的格子讓上面那條一直不成立，空轉到 03:07
    maxFlightFailures: 20,
    // 放下去跟藍圖不符（水倒出去了但不是藍圖的水源，倒到別格）累計幾次就停下：繼續下去會到處灑水
    maxMisplaced: 3,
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
    keyword: '',     // 上次 bp load 指定的關鍵字（之後重新讀藍圖都用它）
    crashes: []      // 全部蓋出錯自動重來的時間
};

const endedListeners = [];

/**
 * 工作自己結束時通知（蓋完、出錯、缺料停下…）。主人 stop、斷線（stopBuild）和出錯後要自動重來的不通知。
 * 建築模式不認識任務模式：結束後要做什麼由 commands 註冊。
 * @param {(event: {bot: any, kind: 'test'|'build', options: any}) => void} listener
 */
function onJobEnded(listener) {
    endedListeners.push(listener);
}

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

/**
 * 重新讀 Litematica 設定與藍圖檔。有給關鍵字就記住，之後沒給都用上次的。
 * 開著的投影不只一個、又沒關鍵字：給了 bot 就照工地設定傳送過去（/ts 分流 → /homes），選離 BOT 最近的那個並記住。
 * @param {string} [keyword]
 * @param {{dimension?: string, bot?: any, isActive?: () => boolean, say?: (text: string) => void, beforeTravel?: () => void}} [options]
 *   dimension：開著的投影不只一個時，優先選這個維度的；beforeTravel：要傳送前先停下其他工作
 */
async function reloadBlueprint(keyword = '', { dimension = '', bot = null, isActive = () => true, say = () => { }, beforeTravel = () => { } } = {}) {
    const { LITEMATICA_CONFIG_DIR, LITEMATICA_WORLD } = config.BUILD;
    const use = keyword || state.keyword;
    try {
        state.blueprint = await loadBlueprint({ configDir: LITEMATICA_CONFIG_DIR, world: LITEMATICA_WORLD, keyword: use, preferDimension: dimension });
    } catch (err) {
        if (!err.candidates || use || !bot || (config.BUILD.SITE_COMMANDS || []).length === 0) throw err;
        state.blueprint = await chooseNearestAtSite(bot, err.candidates, { isActive, say, beforeTravel });
        state.keyword = path.basename(state.blueprint.placement.schematic, '.litematic');
    }
    if (keyword) state.keyword = keyword;
    console.log(`📐 [建築] 讀取藍圖：${describeBlueprint(state.blueprint)}`);
    return state.blueprint;
}

/**
 * 開著的投影不只一個：照工地設定傳送過去，在 BOT 所在的維度裡選離 BOT 最近的那個（要在 siteMaxDistance 內）。
 * 例如終界設定檔還留著以前開的投影，BOT 剛好在終界（材料站）時讀藍圖就分不出來。
 */
async function chooseNearestAtSite(bot, candidates, { isActive, say, beforeTravel }) {
    const names = candidates.map((p) => `${path.basename(p.schematic || '')}@${p.dimension}`).join('、');
    say(`📐 有 ${candidates.length} 個投影開著（${names}），先照工地設定傳送過去，選離我最近的那個`);
    beforeTravel();
    const sent = await site.runSiteCommands(bot, isActive);
    if (!isActive()) throw new Error('已停止');
    if (!sent.ok) throw new Error(`有 ${candidates.length} 個投影開著，想傳送到工地再挑但失敗：${sent.reason}。請私訊 bp load 檔名裡的字 指定`);
    const dimension = String(bot.game && bot.game.dimension || '').replace(/^minecraft:/, '');
    let best = null;
    for (const placement of candidates.filter((p) => p.dimension === dimension)) {
        const bp = await loadFromPlacement(placement);
        const distance = site.distanceToSite(bot, bp);
        if (!best || distance < best.distance) best = { bp, distance };
    }
    if (!best || best.distance > site.SITE_CONFIG.siteMaxDistance) {
        const where = best ? `最近的 ${best.bp.file} 也離我 ${Math.round(best.distance)} 格` : `這裡（${dimension}）沒有投影`;
        throw new Error(`有 ${candidates.length} 個投影開著，傳送到工地後${where}，分不出要蓋哪個。請私訊 bp load 檔名裡的字 指定`);
    }
    console.log(`📐 [建築] ${candidates.length} 個投影裡離工地最近的是 ${best.bp.file}（${Math.round(best.distance)} 格），之後都用它`);
    say(`📐 選了離工地最近的 ${best.bp.file}（${Math.round(best.distance)} 格），之後都用它；要換的話私訊 bp load 檔名裡的字`);
    return best.bp;
}

/** 直接指定藍圖（測試用；平常由 reloadBlueprint 讀 Litematica）。null 連記住的關鍵字一起清掉。 */
function useBlueprint(bp) {
    state.blueprint = bp;
    if (!bp) state.keyword = '';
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
    const what = kind === 'test' ? `測試${displayName(options.block)} ${options.count} 個` : `全部蓋${options.all ? '全部方塊' : (options.blocks || [options.block]).map(displayName).join('、')}`;
    console.log(`🏗️ [建築] 建築模式啟動：${what}${options.onlyFloating ? '（只做懸空的）' : ''}`);
    const run = kind === 'test' ? runTest : runBuild;
    let restart = false;
    const usesWater = options.block === WATER || (options.blocks || []).includes(WATER);
    const runJob = async () => {
        try {
            return await run(bot, options, isActive, reply);
        } finally {
            // 倒完水：空桶送回倉儲（佇列區 → 暫存區 → 基地倉儲區 → 丟掉）；主人 bp stop 的不送，留在身上
            if (usesWater && isActive()) {
                try {
                    await require('./waterBlock').returnEmptyBuckets(bot, isActive, reply);
                } catch (err) {
                    console.error('❌ [建築] 送空桶出錯：', err);
                }
            }
        }
    };
    runJob()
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
            if (!restart) {
                for (const listener of endedListeners) {
                    try {
                        listener({ bot, kind, options });
                    } catch (err) {
                        console.error('❌ [建築] 結束後的處理出錯：', err);
                    }
                }
                return;
            }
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
    const got = await materials.fetchMaterial(bot, itemForBlock(block), wanted - have, isActive);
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

/**
 * 拿目前的藍圖（還沒讀就讀）。挑不到投影是設定問題，重來也一樣：回覆主人怎麼修、回傳 null（不丟錯，才不會自動重來）。
 */
async function blueprintOrReply(bot, reply, isActive = () => true) {
    if (state.blueprint) return state.blueprint;
    try {
        return await reloadBlueprint('', { dimension: bot.game && bot.game.dimension, bot, isActive, say: reply });
    } catch (err) {
        console.log(`❌ [建築] 讀不到藍圖：${errorMessage(err)}`);
        reply(`❌ 讀不到藍圖，先停下：${errorMessage(err)}`);
        return null;
    }
}

async function runTest(bot, options, isActive, reply) {
    const { block, count } = options;
    const name = displayName(block);
    const bp = await blueprintOrReply(bot, reply, isActive);
    if (!bp) return;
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
    let misplaced = 0;
    try {
        for (let n = 0; n < count && pool.length > 0; n++) {
            if (!isActive()) return;
            const target = takeNearest(bot, pool);
            const label = job.label(target);
            const result = await job.buildOne(bot, target, isActive);
            if (!isActive()) return;
            if (!result.ok) {
                failed.push(`${label}：${result.reason}`);
                if (result.misplaced) misplaced += 1;
                if (misplaced >= BUILD_CONFIG.maxMisplaced) {
                    console.log(`🛑 [建築] 放下去跟藍圖不符 ${misplaced} 次，停下來`);
                    reply(`🛑 放下去跟藍圖不符 ${misplaced} 次（${label}：${result.reason}），先停下來，請看現場。`);
                    break;
                }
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
 * 這次全部蓋要做哪些方塊。options.all：藍圖裡 BOT 會放的全部（音階盒排第一，其他照數量多到少）；
 * 不然是 options.blocks（或單一的 options.block）裡藍圖有的。
 * @returns {{blocks: string[], unsupported: string[], absent: string[]}}
 *   unsupported：藍圖裡有、但 BOT 不會放的（主人自己蓋）；absent：指定了但藍圖裡沒有的
 */
function resolveBuildBlocks(bp, options) {
    if (options.all) {
        // 水源不在「全部」裡：倒水意外多（沖掉紅石粉、火把），要主人單獨指定 bp build 水源
        const blocks = Object.keys(bp.counts).filter((b) => isBuildable(b) && b !== WATER)
            .sort((a, b) => ((b === NOTE_BLOCK) - (a === NOTE_BLOCK)) || (bp.counts[b] - bp.counts[a]));
        return { blocks, unsupported: Object.keys(bp.counts).filter((b) => !isBuildable(b)), absent: [], water: bp.counts[WATER] || 0 };
    }
    const wanted = options.blocks || [options.block];
    return { blocks: wanted.filter((b) => bp.counts[b]), unsupported: [], absent: wanted.filter((b) => !bp.counts[b]) };
}

/** buildRound 回傳：剛開始先到工地看過缺什麼（還沒開始蓋），接著去材料站，不算一輪。 */
const SURVEYED = 'surveyed';

function buildName(options, blocks) {
    if (options.all) return '全部方塊';
    return blocks.map(displayName).join('、');
}

/**
 * 背包空格平均分給還缺的材料（一次給一組，輪流給），回傳這趟每種要拿幾個。
 * @param {{block: string, need: number}[]} needs need：還要放幾個（不知道就 Infinity）
 */
function allocateMaterials(bot, needs) {
    let slots = bot.inventory.emptySlotCount();
    const stackSize = (b) => (bot.registry.itemsByName[itemForBlock(b)] && bot.registry.itemsByName[itemForBlock(b)].stackSize) || 64;
    const plan = needs.map(({ block, need }) => {
        const short = Math.max(0, need - countItem(bot, block));
        return { block, short, stacks: Math.ceil(short / stackSize(block)), count: 0 };
    });
    while (slots > 0 && plan.some((p) => p.stacks > 0)) {
        for (const p of plan) {
            if (slots === 0) break;
            if (p.stacks <= 0) continue;
            p.stacks -= 1;
            p.count += stackSize(p.block);
            slots -= 1;
        }
    }
    return plan.filter((p) => p.count > 0).map((p) => ({ block: p.block, count: Math.min(p.count, p.short) }));
}

/**
 * 從 pool 挑下一個：BOT 正站在裡面的格子排最後；同一直排下面還沒蓋的先不蓋上面（由下往上，免得懸空、沙子掉、把下面封住）；
 * 剩下的挑最近的。
 */
function takeNext(bot, pool) {
    const here = bot.entity.position;
    const pending = new Set(pool.filter((t) => t.action === 'place').map((t) => posKey(t.pos.x, t.pos.y, t.pos.z)));
    let best = -1;
    let bestScore = null;
    pool.forEach((t, i) => {
        const inside = bodyOverlapsCell(here, t.pos) ? 1 : 0;
        const waiting = pending.has(posKey(t.pos.x, t.pos.y - 1, t.pos.z)) ? 1 : 0;
        const score = [inside, waiting, t.pos.distanceTo(here)];
        if (!bestScore || score[0] < bestScore[0] || (score[0] === bestScore[0] && (score[1] < bestScore[1] || (score[1] === bestScore[1] && score[2] < bestScore[2])))) {
            best = i;
            bestScore = score;
        }
    });
    return pool.splice(best, 1)[0];
}

/**
 * 全部蓋：一輪一輪做到完成（可以同時蓋好幾種材料）。
 *   0. 剛開始先到工地看一次還缺什麼（不照藍圖總數拿，蓋好的就不拿）；全部蓋好就直接結束
 *   1. 剩下要做的格子，身上的材料一個都做不了，就去材料站一趟：背包平均分給還缺的材料；
 *      拿不到的材料（沒貨、沒有樣品）私訊主人、先跳過，下一趟再試；一種都沒拿到就停下
 *   2. 到工地（第一輪和傳送後確認安全模式）、比對現場
 *   3. 只做身上有材料的格子，由下往上、由近到遠；某種材料用完就跳過那種，全部做不了就結束這一輪
 *   4. 回報進度，下一輪
 * 同一格失敗 maxFailuresPerCell 次就跳過，全部做完後列出來。
 * 被打死：這一輪中斷，重生後從 1 重新開始（材料掉了會再去拿、傳送後再確認安全模式）。
 */
async function runBuild(bot, options, isActive, reply) {
    const bp = await blueprintOrReply(bot, reply, isActive);
    if (!bp) return;
    const { blocks, unsupported, absent, water } = resolveBuildBlocks(bp, options);
    const name = buildName(options, blocks);
    if (blocks.length === 0) {
        reply(options.all ? `藍圖 ${bp.file} 裡沒有 BOT 會放的方塊。` : `藍圖 ${bp.file} 裡沒有${absent.map(displayName).join('、')}。`);
        return;
    }
    const multi = blocks.length > 1;
    reply(`🏗️ 開始全部蓋${name}：${bp.file}，原點 (${bp.placement.origin.join(', ')}) ${bp.dimension}（投影設定檔存於 ${require('./wrongBlocks').savedAtText(bp)}，之後在遊戲裡動過投影要先換維度或重登再 bp load）。私訊 bp status 看進度、bp stop 停止。`);
    if (multi) reply(`要蓋：${blocks.map((b) => `${displayName(b)} ${bp.counts[b]}`).join('、')}`);
    const generic = blocks.filter((b) => genericInfo(b));
    if (generic.length > 0) {
        console.log(`🧪 [建築] 通用規則接手（還沒實測過，放錯、放不上都會記 LOG）：${generic.map((b) => `${b}（${genericInfo(b).mount}）`).join('、')}`);
        reply(`🧪 這幾種用通用規則放、還沒實測過，蓋完請看一下方向：${generic.map((b) => `${displayName(b)} ${bp.counts[b]}`).join('、')}`);
    }
    if (unsupported.length > 0) {
        const text = (names) => names.sort((a, b) => bp.counts[b] - bp.counts[a]).map((b) => `${b} ${bp.counts[b]}`).join('、');
        const creative = unsupported.filter(isCreativeOnly);
        const manual = unsupported.filter((b) => !isCreativeOnly(b));
        if (manual.length > 0) reply(`🙋 BOT 還不會放、要你蓋的：${text(manual)}`);
        if (creative.length > 0) reply(`⛔ 生存拿不到的創造模式方塊，BOT 不放：${text(creative)}`);
    }
    if (absent.length > 0) reply(`藍圖裡沒有${absent.map(displayName).join('、')}，略過。`);
    if (water > 0) reply(`💧 藍圖裡有水源 ${water} 個，全部蓋不倒水（怕沖掉紅石），其他蓋好後請另外下 bp build 水源。`);

    const failures = new Map(); // 格子 → { count, reason, label }
    const isSkipped = (t) => (failures.get(posKey(t.pos.x, t.pos.y, t.pos.z)) || { count: 0 }).count >= BUILD_CONFIG.maxFailuresPerCell;
    const missing = new Map(); // 缺貨的材料 → 原因（拿到了就刪掉）
    const carried = () => blocks.reduce((sum, b) => sum + countItem(bot, b), 0);
    const workable = (t) => t.action !== 'place' || countItem(bot, t.block) > 0;
    // 上一輪結束時還沒做的格子（決定要不要去拿材料、拿哪些）；還沒比對過是 null
    let remaining = null;
    let firstRound = true;
    let idleRounds = 0;
    let doneTotal = 0;
    let flightFails = 0; // 上次做成之後，因為不能飛而失敗的格數
    let misplaced = 0;   // 放下去跟藍圖不符的次數（水倒到別格），到 maxMisplaced 就停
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
            if (keepGoing === SURVEYED) round -= 1; // 剛開始先看工地那趟不算一輪
        }
    } finally {
        deaths.remove();
    }

    /** 比對現場，列出所有材料要做的格子（每格標上 block）。 */
    function planAll() {
        const parts = blocks.map((block) => ({ block, job: jobs.planJob(bot, bp, { ...options, block }) }));
        const byBlock = new Map(parts.map((p) => [p.block, p.job]));
        return {
            summary: parts.map((p) => (multi ? `【${displayName(p.block)}】${p.job.summary}` : p.job.summary)).join(' '),
            pool: parts.flatMap((p) => p.job.pool.map((t) => ({ ...t, block: p.block }))).filter((t) => !isSkipped(t)),
            done: parts.reduce((sum, p) => sum + p.job.done, 0),
            total: parts.reduce((sum, p) => sum + p.job.total, 0),
            label: (t) => byBlock.get(t.block).label(t),
            buildOne: (b, t, active) => byBlock.get(t.block).buildOne(b, t, active)
        };
    }

    /**
     * 去材料站一趟。
     * @returns {Promise<{ok: boolean, reason?: string}>} ok：拿到東西了（或身上本來就有能做的）
     */
    async function restock(round) {
        const needs = remaining
            ? blocks.map((block) => ({ block, need: remaining.filter((t) => t.block === block && t.action === 'place').length })).filter((n) => n.need > 0)
            : blocks.map((block) => ({ block, need: multi ? bp.counts[block] : Infinity }));
        const wants = allocateMaterials(bot, needs);
        if (wants.length === 0) return { ok: false, reason: '背包沒有空位放材料' };
        const shortText = wants.map((w) => `${displayName(w.block)} ${w.count}`).join('、');
        reply(multi ? `去材料站拿：${shortText}` : `身上${name} ${countItem(bot, blocks[0])} 個，去材料站拿。`);
        const reasons = [];
        let warp = true;
        for (const { block, count } of wants) {
            const got = await materials.fetchMaterial(bot, itemForBlock(block), count, isActive, { warp });
            if (!isActive()) return { ok: false, reason: '已停止' };
            if (got.atStation === false) return { ok: false, reason: got.reason };
            warp = false;
            const have = countItem(bot, block);
            if (got.got > 0) {
                if (missing.has(block)) reply(`📦 ${displayName(block)}補貨了，接著蓋。`);
                missing.delete(block);
                // 材料站快沒貨了：私訊主人補貨（不受 notify 開關影響）；身上的先拿去蓋
                if (got.restock) reply(`📦 ${got.restock}（身上有 ${have} 個，先拿去蓋）`);
                continue;
            }
            const reason = got.reason || got.restock || '沒拿到';
            reasons.push(multi ? `${displayName(block)}：${reason}` : reason);
            if (multi && !missing.has(block)) reply(`📦 ${displayName(block)}${got.restock ? '缺貨' : '拿不到'}（${reason}），先跳過，蓋其他的。`);
            missing.set(block, reason);
        }
        const canWork = remaining ? remaining.some(workable) : carried() > 0;
        if (!canWork) return { ok: false, reason: reasons.join('｜') || '沒拿到材料' };
        return { ok: true };
    }

    /** 一輪；回傳 false 代表整個全部蓋結束，SURVEYED 代表剛看過工地、這輪不算。 */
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

        // 1. 材料：剩下的格子身上的材料都做不了才去拿（剛開始還沒看過工地：先去工地看缺什麼，不拿）
        const needTrip = Boolean(remaining) && remaining.length > 0 && !remaining.some(workable);
        if (needTrip) {
            const material = await restock(round);
            if (!isActive()) return false;
            if (deaths.died()) return true; // 去拿材料的路上被打死，重來
            if (!material.ok) {
                reply(`❌ 第 ${round} 輪拿不到材料，停止：${material.reason}`);
                if (multi && missing.size > 0) reply(`其他能蓋的都蓋好了。缺：${[...missing.keys()].map(displayName).join('、')}，補貨後再 bp build。`);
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

        const job = planAll();
        console.log(`🔍 [建築] 第 ${round} 輪：${job.summary}`);
        if (job.pool.length === 0) {
            finishBuild(reply, name, job, failures, { bot, bp });
            return false;
        }
        const pool = job.pool.filter(workable);
        if (pool.length === 0 && remaining === null) {
            // 剛開始：看過工地了，身上的材料都用不上 → 照現場還缺的去材料站拿（不算一輪沒做事）
            remaining = job.pool;
            const left = blocks.map((b) => [b, remaining.filter((t) => t.block === b && t.action === 'place').length]).filter(([, n]) => n > 0);
            console.log(`🔍 [建築] 先看過工地：還要放 ${left.map(([b, n]) => `${displayName(b)} ${n}`).join('、') || '0'}，去材料站拿`);
            return SURVEYED;
        }

        // 3. 由下往上、由近到遠做（身上沒有的材料先跳過）
        let doneThisRound = 0;
        let endReason = pool.length > 0 ? '這輪能做的都做完了' : '身上的材料都用不上';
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
                const target = takeNext(bot, pool);
                if (!workable(target)) {
                    // 這種材料用完了：同種的都先拿掉，繼續做其他材料
                    console.log(`📦 [建築] ${displayName(target.block)}用完了${multi ? '，先做其他材料' : ''}`);
                    for (let i = pool.length - 1; i >= 0; i--) if (pool[i].block === target.block && pool[i].action === 'place') pool.splice(i, 1);
                    endReason = multi ? '身上的材料用完了' : `${name}用完了`;
                    continue;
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
                    if (result.misplaced) {
                        misplaced += 1;
                        console.log(`🪣⚠️ [建築] 放下去跟藍圖不符第 ${misplaced} 次：${label}：${result.reason}`);
                        if (misplaced >= BUILD_CONFIG.maxMisplaced) {
                            setProgress(`放下去跟藍圖不符 ${misplaced} 次，停下來（最後：${label}：${result.reason}）`);
                            reply(`🛑 放下去跟藍圖不符 ${misplaced} 次（最後：${label}：${result.reason}），先停下來，請看現場清掉倒錯的水。`);
                            return false;
                        }
                    }
                    if (isFlightFailure(bot, result.reason)) flightFails += 1;
                    const out = flightFails > 0 ? flightTimeOut(bot, flightFails) : null;
                    if (out) {
                        setProgress(`飛行時間用完了（${out}，最後：${label}：${result.reason}）`);
                        reply(`❌ 飛行時間用完了（${out}），先結束建築、回去做任務。飛行時間恢復後再 bp build。`);
                        return false;
                    }
                    continue;
                }
                flightFails = 0;
                doneThisRound += 1;
                doneTotal += 1;
                console.log(`🧱 [建築] ✅ ${label}${result.text}`);
                if (doneTotal % BUILD_CONFIG.progressLogEvery === 0) {
                    setProgress(`第 ${round} 輪進行中：這次開工已做 ${doneTotal} 個，這輪還能做 ${pool.length} 個，身上材料剩 ${carried()} 個`);
                }
            }
        } finally {
            await endHover(bot);
        }

        // 4. 回報這一輪（重新比對：主人可能也在蓋）
        const after = planAll();
        remaining = after.pool;
        const placeLeft = remaining.filter((t) => t.action === 'place').length;
        const skippedCount = [...failures.values()].filter((f) => f.count >= BUILD_CONFIG.maxFailuresPerCell).length;
        const missingText = missing.size > 0 ? `，缺貨先跳過：${[...missing.keys()].map(displayName).join('、')}` : '';
        setProgress(`第 ${round} 輪結束（${endReason}）：這輪做了 ${doneThisRound} 個，${name}正確 ${after.done}/${after.total}，`
            + `還要放 ${placeLeft} 個，跳過 ${skippedCount} 個，身上${multi ? '材料' : ''}剩 ${carried()} 個${missingText}`);
        reply(`📊 ${state.progress}`);
        if (multi) console.log(`🔍 [建築] ${after.summary}`);

        idleRounds = doneThisRound > 0 ? 0 : idleRounds + 1;
        if (idleRounds >= BUILD_CONFIG.maxIdleRounds && !deaths.died()) {
            reply(`❌ 連續 ${idleRounds} 輪一個都沒做成，先停下來。最近的失敗：${lastFailures(failures, 3)}`);
            return false;
        }
        return true;
    }
}

/** 這格失敗是不是因為不能飛（伺服器收回飛行權限、不准飛、把 BOT 拉回去）。 */
function isFlightFailure(bot, reason = '') {
    if (/不准飛|拉回|收回飛行權限/.test(reason)) return true;
    return !canFly(bot) && /飛不過去/.test(reason);
}

/**
 * 因為不能飛而失敗了 fails 格之後，算不算飛行時間用完：回傳說明文字，還沒用完回傳 null。
 * 側邊欄讀得到就照它（0 天 0 秒才算）；讀不到才看 fails 到了 maxFlightFailures 沒。
 */
function flightTimeOut(bot, fails, readTime = readFlightTime) {
    const time = readTime(bot);
    const empty = isFlightTimeEmpty(time);
    if (empty === true) return `側邊欄：領地飛行 ${describeFlightTime(time)}`;
    if (empty === false) return null;
    return fails >= BUILD_CONFIG.maxFlightFailures ? `讀不到側邊欄的飛行時間，連續 ${fails} 格因為不能飛而失敗` : null;
}

function lastFailures(failures, limit) {
    return [...failures.values()].slice(-limit).map((f) => `${f.label}：${f.reason}`).join('｜') || '沒有';
}

function finishBuild(reply, name, job, failures, { bot, bp } = {}) {
    const skippedList = [...failures.values()].filter((f) => f.count >= BUILD_CONFIG.maxFailuresPerCell);
    setProgress(`${name}能做的都做完了：正確 ${job.done}/${job.total}。${job.summary}`);
    reply(`✅ ${state.progress}`);
    if (skippedList.length > 0) {
        reply(`⚠️ 跳過 ${skippedList.length} 格（試了 ${BUILD_CONFIG.maxFailuresPerCell} 次都失敗，詳細在小黑窗）：`
            + skippedList.slice(0, 5).map((f) => f.label).join('、') + (skippedList.length > 5 ? '…' : ''));
        for (const f of skippedList) console.log(`⚠️ [建築] 跳過 ${f.label}：${f.reason}`);
    }
    // 現場有別的方塊佔住的格子 BOT 不拆：提醒主人有幾格、去哪看座標
    if (bot && bp) {
        const count = wrongBlocks.surveyWrongBlocks(bot, bp).wrong.length;
        if (count > 0) reply(`🧱 ${wrongBlocks.wrongHint(count)}`);
    }
}

module.exports = {
    BUILD_CONFIG,
    isBuildRunning,
    onJobEnded,
    currentJob,
    startTest,
    startBuild,
    stopBuild,
    reloadBlueprint,
    getBlueprint,
    useBlueprint,
    getProgress,
    wearPumpkin,
    allocateMaterials,
    resolveBuildBlocks,
    isFlightFailure,
    flightTimeOut,
    inspect: (...args) => site.inspect(...args),
    inspectFresh: (...args) => site.inspectFresh(...args),
    refreshIfHidden: (...args) => site.refreshIfHidden(...args),
    describeInspect: (...args) => site.describeInspect(...args),
    offsetText: (...args) => site.offsetText(...args),
    isAtSite: (...args) => site.isAtSite(...args),
    isAtSiteForSure: (...args) => site.isAtSiteForSure(...args),
    travelToSite: (...args) => site.travelToSite(...args),
    pauseAtSite: (...args) => site.pause(...args),
    SITE_CONFIG: site.SITE_CONFIG,
    distanceToSite: (...args) => site.distanceToSite(...args)
};
