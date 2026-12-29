// 範圍採收（harvest 步驟）與破壞方塊（dig 步驟，見 dig.js）共用的引擎：
// 在起點附近找指定方塊，搆得到就採，搆不到就走過去再採，直到任務系統叫停。
// harvest 適合一大片、位置不固定的作物（例如歌萊株）；固定一格的骨粉流用 farmingModule。
// maxDepth、craft、rtp 只給 dig 用（tasks.js 檢查時會擋），收穫作物不會亂跑去別的地方。
const { goals: { GoalNear, GoalBlock } } = require('mineflayer-pathfinder');
const { safeMovements, applyWild, touchesLava } = require('../core/safeMovements');
const { Vec3 } = require('vec3');
const { sleep, withTimeout, haltBot, errorMessage } = require('../core/utils');
const { pause } = require('./shared');
const { craftInInventory, getLastInventoryCraftFailure } = require('./inventoryCraft');
const { craftInTable, getLastCraftFailure } = require('./tableCraft');
const { openPortableTable, findOpenSpots, PORTABLE_TABLE_CONFIG } = require('./portableTable');
const { equipToHand } = require('./equipItem');
const { planAndWalk } = require('./movement');
const { TaskMovements } = require('./pathMoves');

const HARVEST_CONFIG = {
    reach: 4.5,             // 不用移動就能採的距離（從眼睛算）
    walkReach: 4,           // 走過去時走到「眼睛離目標這麼近」就停（比 reach 小一點，站不到格子正中央也搆得到）
    planTimeoutMs: 3000,    // 先算完整路線最多算這麼久；算不出來就改成邊算邊走（舊做法），不在原地乾等
    maxReachHeight: 4,      // 比腳高出這麼多的方塊，走過去也採不到，不列入要走過去的目標
    gotoTimeoutMs: 15000,
    digTimeoutMs: 5000,     // 預估挖掘時間之外再多給這麼久（終界石這種硬方塊用手挖要十幾秒）
    idleWaitMs: 1000,       // 範圍內沒東西可採時，隔多久再找
    skipMs: 60000,          // 走不到的方塊先略過這麼久
    rejectCheckTicks: 10,   // 採完等這麼久再確認方塊是否真的不見
    rejectedSkipMs: 300000, // 被伺服器擋下（方塊又長回來）的格子略過這麼久
    fixedRetryMs: 1000,
    fixedDriftDistance: 1.5,   // 定點採集：離開始站的格子超過這麼遠（被伺服器拉走、被推走）就走回去
    fixedReturnEveryMs: 10000, // 走回去失敗的話，隔這麼久再試     // 定點採集（fixed）：擋下或失敗的格子只略過這麼久，先輪別格，很快再試
    reportEveryMs: 30000,
    collectRadius: 3,       // craft 時：挖完撿這個距離內的掉落物
    collectWaitTicks: 5,    // 挖完等掉落物生成
    collectTimeoutMs: 5000,
    craftTimeoutMs: 30000,  // 自己點的背包合成：整組直接放約 2 秒，右鍵分 64 個約 8 秒
    craftMaxPerRound: 16,   // 一輪最多合成幾批（每批最多 64 份）
    rtpIdleMs: 30000,       // rtp：連續這麼久找不到可採的方塊就換地方
    rtpFailLimit: 5,        // rtp：連續這麼多次走不到、挖失敗或被擋下就換地方
    rtpMinIntervalMs: 30000, // 兩次 rtp 至少間隔這麼久，避免洗版（連續失敗到上限但還沒到時間：先停手等，到了馬上 rtp）
    rtpWaitMs: 10000,       // 送出 rtp 後等傳送完成
    rtpMovedDistance: 8     // 位置移動超過這麼遠才算傳送成功
};

// dig 遇到身上沒有挖得動的工具（例如鎬子挖壞了）時對 bot 發出這個事件並停下；
// 任務模式收到會回基地補給、從第一步重來，試跑收到會回報失敗。
const NEED_TOOL_EVENT = 'taskNeedsTool';

let generation = 0;
let running = false;
let label = '範圍採收'; // 小黑窗的標籤：harvest 是「範圍採收」，dig 是「破壞方塊」

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{blocks: string[], radius?: number, mature?: boolean, notOn?: string[], fixed?: boolean, maxDepth?: number, craft?: string, rtp?: boolean|string, mode?: string, rightClick?: boolean, requireTool?: boolean, tool?: string}} options
 *   blocks：要採的方塊名稱；radius：以起點為中心的搜尋半徑；mature：只採 age 已到最大值的方塊（沒有 age 的方塊不受影響）；
 *   notOn：長在這些方塊上的不採（例如歌萊的根部長在終界石上，公共農田不准採）；
 *   fixed：定點採集，只採站著就搆得到的，不走動；被伺服器擋下也不等 5 分鐘，很快就再試；
 *   maxDepth：最多挖到腳下幾格深（1 = 只挖腳底那一層），避免越挖越深把自己困在坑裡；
 *   craft：每挖完一格就撿掉落物，材料夠就用背包 2×2 合成這個物品（例如 end_stone_bricks）；
 *   rtp：附近挖完或一直失敗時自動隨機傳送換地方（true = '/rtp'，也可以寫別的指令）
 *   requireTool：沒有挖得動的工具（徒手挖不會掉東西）就發出 NEED_TOOL_EVENT 並停下，不徒手硬挖（dig 用）；
 *   rightClick：右鍵採果實不破壞方塊（甜莓叢、螢光莓藤），只挑有果實的，採完植物還在會再長；
 *   tool：固定拿這個工具採（例如藤蔓要 'shears' 剪刀才會掉落，自動挑工具會挑到斧頭）；身上沒有就停下不採；
 *   maxDepth、craft、rtp 只有 dig 步驟會傳進來；mode 是小黑窗標籤
 *   不論設定，都不會挖自己腳下踩著的方塊（終界外島腳下就是虛空）
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startHarvestLoop(bot, { blocks, radius = 12, mature = false, notOn = [], fixed = false, maxDepth, craft, rtp, mode = '範圍採收', rightClick = false, requireTool = false, tool }) {
    stopHarvestLoop();
    label = mode;
    const blockTypes = (blocks || []).map((name) => bot.registry.blocksByName[name]).filter(Boolean);
    if (blockTypes.length === 0 || blockTypes.length !== blocks.length) {
        console.log(`❌ [${label}] 方塊名稱有誤：${JSON.stringify(blocks)}`);
        return false;
    }
    if (!notOn.every((name) => bot.registry.blocksByName[name])) {
        console.log(`❌ [${label}] notOn 方塊名稱有誤：${JSON.stringify(notOn)}`);
        return false;
    }
    if (tool && !bot.registry.itemsByName[tool]) {
        console.log(`❌ [${label}] tool 物品名稱有誤：${tool}`);
        return false;
    }
    if (craft && !bot.registry.itemsByName[craft]) {
        console.log(`❌ [${label}] craft 物品名稱有誤：${craft}`);
        return false;
    }

    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration;
    const origin = bot.entity.position.floored();
    console.log(fixed
        ? `🌱 [定點採集] 站在 (${origin.x}, ${origin.y}, ${origin.z}) 採收搆得到的 ${blocks.join('、')}，不走動`
        : `${label === '破壞方塊' ? '⛏️' : '🌱'} [${label}] 開始${label === '破壞方塊' ? '破壞' : '採收'} ${blocks.join('、')}，以 (${origin.x}, ${origin.y}, ${origin.z}) 為中心半徑 ${radius} 格`);

    harvestLoop(bot, { blockTypes, radius, mature, notOn: new Set(notOn), origin, fixed, maxDepth, craft, rightClick, requireTool, tool, rtpCommand: rtp === true ? '/rtp' : (rtp || null) }, isActive)
        .catch((err) => console.error(`❌ [${label}] 意外結束：`, errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopHarvestLoop() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log(`🛑 [${label}] 已停止。`);
}

/**
 * 右鍵採得到果實嗎：螢光莓藤看 berries 屬性；甜莓叢 age 2 以上就有果實（3 是滿的）；其他看是否成熟。
 */
function hasFruit(block, registry) {
    const props = block.getProperties();
    if (props.berries !== undefined) return props.berries === true || props.berries === 'true';
    if (block.name === 'sweet_berry_bush') return Number(props.age) >= 2;
    return isMature(block, registry);
}

/** 右鍵採果實。手上拿骨粉會變成催熟，先收起來。 */
async function pickFruit(bot, block) {
    if (bot.heldItem && bot.heldItem.name === 'bone_meal') {
        await withTimeout(bot.unequip('hand'), HARVEST_CONFIG.digTimeoutMs, '收起骨粉逾時');
    }
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
    await withTimeout(bot.activateBlock(block), HARVEST_CONFIG.digTimeoutMs, '右鍵逾時');
}

/** age 屬性到最大值才算成熟；方塊沒有 age 屬性時一律算成熟。 */
function isMature(block, registry) {
    const rawAge = block.getProperties().age;
    if (rawAge === undefined) return true;
    const age = Number(rawAge); // 方塊屬性值是字串，例如 '5'
    const blockInfo = registry.blocks[block.type];
    const ageState = blockInfo && (blockInfo.states || []).find((state) => state.name === 'age');
    return !ageState || age >= ageState.num_values - 1;
}

/**
 * 自動 rtp 這一輪要做什麼：'rtp' 現在換地方；'wait' 連續失敗到上限但離上次 rtp 太近，停手等 waitMs；'go' 照常找方塊。
 * @returns {{action: 'rtp'|'wait'|'go', waitMs?: number}}
 */
function rtpStep({ rtpCommand, failures, idleSince, lastRtpAt }, now = Date.now()) {
    if (!rtpCommand) return { action: 'go' };
    const tooFailed = failures >= HARVEST_CONFIG.rtpFailLimit;
    const tooIdle = idleSince !== null && now - idleSince >= HARVEST_CONFIG.rtpIdleMs;
    const sinceRtp = now - lastRtpAt;
    if ((tooFailed || tooIdle) && sinceRtp >= HARVEST_CONFIG.rtpMinIntervalMs) return { action: 'rtp' };
    if (tooFailed) return { action: 'wait', waitMs: HARVEST_CONFIG.rtpMinIntervalMs - sinceRtp };
    return { action: 'go' };
}

async function harvestLoop(bot, { blockTypes, radius, mature, notOn, origin: startOrigin, fixed, maxDepth, craft, rightClick, requireTool, tool, rtpCommand }, isActive) {
    const ids = blockTypes.map((type) => type.id);
    const skipped = new Map(); // "x,y,z" → 略過到什麼時候
    let origin = startOrigin;
    let harvested = 0;
    let lastReportAt = Date.now();
    // 自動 rtp 用：從什麼時候開始找不到目標、連續失敗幾次、上次 rtp 的時間（開始時算剛 rtp 過）
    let idleSince = null;
    let failures = 0;
    let lastRtpAt = Date.now();
    const shouldRtp = () => rtpStep({ rtpCommand, failures, idleSince, lastRtpAt }).action === 'rtp';

    let waitRtpLogged = false;
    let lastReturnAt = 0;
    while (isActive()) {
        // 定點採集：被伺服器拉走（例如飛過去落地後才被拉回）就走回開始站的格子，不在搆不到的地方空等
        if (fixed && Date.now() - lastReturnAt >= HARVEST_CONFIG.fixedReturnEveryMs) {
            const here = bot.entity.position;
            const drift = Math.hypot(here.x - (startOrigin.x + 0.5), here.z - (startOrigin.z + 0.5));
            if (drift > HARVEST_CONFIG.fixedDriftDistance || Math.abs(here.y - startOrigin.y) > 1) {
                lastReturnAt = Date.now();
                console.log(`↩️ [定點採集] BOT 被移到 (${here.x.toFixed(1)}, ${here.y.toFixed(1)}, ${here.z.toFixed(1)})，離開始站的 (${startOrigin.x}, ${startOrigin.y}, ${startOrigin.z}) ${drift.toFixed(1)} 格，走回去`);
                const back = await planAndWalk(bot, new GoalBlock(startOrigin.x, startOrigin.y, startOrigin.z), isActive);
                if (!isActive()) return;
                if (!back.ok) console.log(`⚠️ [定點採集] 走不回去（${back.reason}），${HARVEST_CONFIG.fixedReturnEveryMs / 1000} 秒後再試`);
                continue;
            }
        }
        if (Date.now() - lastReportAt >= HARVEST_CONFIG.reportEveryMs) {
            console.log(`📊 [${label}] 已採 ${harvested} 格`);
            lastReportAt = Date.now();
        }

        // 連續失敗到上限（例如地獄地形複雜，一直搆不到）但離上次 rtp 還太近：不再一格一格試（洗版又白走），等到時間就 rtp
        const step = rtpStep({ rtpCommand, failures, idleSince, lastRtpAt });
        if (step.action === 'wait') {
            const { waitMs } = step;
            if (!waitRtpLogged) {
                console.log(`⏳ [${label}] 連續 ${failures} 次採不到，停手等 ${Math.ceil(waitMs / 1000)} 秒後 ${rtpCommand} 換地方`);
                waitRtpLogged = true;
            }
            haltBot(bot);
            await pause(Math.min(waitMs, HARVEST_CONFIG.idleWaitMs), isActive);
            continue;
        }
        waitRtpLogged = false;

        if (shouldRtp()) {
            const reason = failures >= HARVEST_CONFIG.rtpFailLimit
                ? `連續 ${failures} 次採不到`
                : `${Math.round((Date.now() - idleSince) / 1000)} 秒沒找到可採的方塊`;
            lastRtpAt = Date.now();
            const newOrigin = await randomTeleport(bot, rtpCommand, reason, isActive);
            if (!isActive()) return;
            if (newOrigin) {
                origin = newOrigin;
                skipped.clear();
            }
            idleSince = null;
            failures = 0;
            continue;
        }

        const target = findTarget(bot, { ids, radius, mature, notOn, origin, skipped, fixed, maxDepth, rightClick });
        if (!target) {
            if (idleSince === null) idleSince = Date.now();
            await sleep(HARVEST_CONFIG.idleWaitMs);
            continue;
        }
        idleSince = null;

        const key = target.position.toString();
        try {
            if (!canReach(bot, target)) {
                if (fixed) continue; // 定點採集不走動（findTarget 已只挑搆得到的，這裡是保險）
                // rtp 到荒野的破壞方塊任務：走路可以挖開擋路的、墊腳（避開虛空和岩漿）；其他（別人的農場）不挖不墊
                await walkAround(bot, target, isActive, { wild: Boolean(rtpCommand) });
                if (!isActive()) return;
                if (!canReach(bot, target)) throw new Error('走到旁邊還是搆不到');
            }
            const current = bot.blockAt(target.position);
            if (!current || !ids.includes(current.type)) continue; // 已經被別人採走或連帶掉落
            if (requireTool && !hasHarvestTool(bot, current)) {
                haltBot(bot);
                console.log(`🪓 [${label}] 身上沒有挖得動 ${current.name} 的工具（鎬子壞了？），停止挖掘`);
                bot.emit(NEED_TOOL_EVENT, { block: current.name });
                stopHarvestLoop();
                return;
            }
            if (tool && !(await equipNamedTool(bot, tool))) {
                haltBot(bot);
                console.log(`✂️ [${label}] 身上沒有 ${tool}（壞了？），採了也不會掉落，停止採收`);
                bot.emit(NEED_TOOL_EVENT, { block: current.name, tool });
                stopHarvestLoop();
                return;
            }
            if (rightClick) {
                await pickFruit(bot, current);
            } else {
                if (!tool) await equipBestTool(bot, current);
                const digTimeoutMs = (bot.digTime ? bot.digTime(current) : 0) + HARVEST_CONFIG.digTimeoutMs;
                await withTimeout(bot.dig(current, true), digTimeoutMs, 'DigTimeout');
            }

            // 伺服器不准採時（例如公共農田的根部），方塊會被放回去；不確認的話會一直重採同一格。
            // 右鍵採果實：果實還在就是沒採到
            await bot.waitForTicks(HARVEST_CONFIG.rejectCheckTicks);
            const after = bot.blockAt(target.position);
            const failed = rightClick
                ? Boolean(after) && hasFruit(after, bot.registry)
                : Boolean(after) && after.type === current.type;
            if (failed) {
                if (fixed) {
                    skipped.set(key, Date.now() + HARVEST_CONFIG.fixedRetryMs);
                    console.log(`🚫 [定點採集] (${key}) ${current.name} 被伺服器擋下，先換別格，等等再試`);
                } else {
                    skipped.set(key, Date.now() + HARVEST_CONFIG.rejectedSkipMs);
                    console.log(`🚫 [${label}] (${key}) ${current.name} 被伺服器擋下，5 分鐘內不再採這格`);
                }
                failures += 1;
                continue;
            }
            harvested += 1;
            failures = 0;
            if (craft) {
                await collectDrops(bot, target.position, isActive);
                if (!isActive()) return;
                await craftAll(bot, craft);
            }
        } catch (err) {
            haltBot(bot);
            if (!isActive()) return;
            skipped.set(key, Date.now() + (fixed ? HARVEST_CONFIG.fixedRetryMs : HARVEST_CONFIG.skipMs));
            failures += 1;
            console.log(`⚠️ [${label}] 略過 (${key})：${errorMessage(err)}`);
        }
    }
}

/**
 * 送出隨機傳送指令並等傳送完成。位置有明顯移動才算成功，回傳新的搜尋中心；
 * 沒動（rtp 冷卻中、被擋）回傳 null，留在原地繼續找，等下一次間隔到了再試。
 */
async function randomTeleport(bot, command, reason, isActive) {
    haltBot(bot);
    const before = bot.entity.position.clone();
    console.log(`🎲 [${label}] ${reason}，送出 ${command} 換地方`);
    bot.chat(command);
    await pause(HARVEST_CONFIG.rtpWaitMs, isActive);
    if (!isActive()) return null;
    const after = bot.entity.position;
    if (after.distanceTo(before) < HARVEST_CONFIG.rtpMovedDistance) {
        console.log(`⚠️ [${label}] ${command} 後位置沒變，可能還在冷卻，${HARVEST_CONFIG.rtpMinIntervalMs / 1000} 秒後再試`);
        return null;
    }
    const origin = after.floored();
    console.log(`📍 [${label}] 傳送到 (${origin.x}, ${origin.y}, ${origin.z})，以這裡為中心繼續採`);
    return origin;
}

function canReach(bot, block) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    return eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= HARVEST_CONFIG.reach;
}

/** 腳下方塊是否在 notOn 清單裡。 */
function isOnExcludedBlock(bot, block, notOn) {
    if (notOn.size === 0) return false;
    const below = bot.blockAt(block.position.offset(0, -1, 0));
    return Boolean(below) && notOn.has(below.name);
}

/**
 * 先採搆得到的，再找走過去採得到的。同一批由高往低採：
 * 歌萊這類一整株的作物，先採低處會把上面還沒成熟的部分一起弄掉，公共農田會擋下。
 */
function findTarget(bot, { ids, radius, mature, notOn, origin, skipped, fixed = false, maxDepth, rightClick = false }) {
    const now = Date.now();
    const minY = maxDepth === undefined ? -Infinity : Math.floor(bot.entity.position.y) - maxDepth;
    const positions = bot.findBlocks({ matching: ids, point: origin, maxDistance: radius, count: 256 });
    const candidates = positions
        .filter((position) => (skipped.get(position.toString()) ?? 0) <= now)
        .map((position) => bot.blockAt(position))
        .filter((block) => block
            && (rightClick ? hasFruit(block, bot.registry) : (!mature || isMature(block, bot.registry)))
            && !isOnExcludedBlock(bot, block, notOn)
            && block.position.y >= minY
            && !isUnderFeet(bot, block)
            && !touchesLava(bot, block.position)); // 貼著岩漿的不挖（挖了岩漿會流出來）

    const reachable = candidates.filter((block) => canReach(bot, block));
    const pool = reachable.length > 0 || fixed
        ? reachable
        : candidates.filter((block) => block.position.y - bot.entity.position.y <= HARVEST_CONFIG.maxReachHeight);

    const feet = bot.entity.position;
    pool.sort((a, b) => (b.position.y - a.position.y) || (a.position.distanceTo(feet) - b.position.distanceTo(feet)));
    return pool[0] || null;
}

/** 是不是 BOT 正踩著的方塊（BOT 寬 0.6，站在格線上時可能同時踩著好幾格）。 */
function isUnderFeet(bot, block) {
    const feet = bot.entity.position;
    const { x, y, z } = block.position;
    return y === Math.floor(feet.y - 0.001)
        && x < feet.x + 0.3 && x + 1 > feet.x - 0.3
        && z < feet.z + 0.3 && z + 1 > feet.z - 0.3;
}

/**
 * 身上有沒有能「採到」這個方塊的工具：方塊沒限定工具（harvestTools 為空）就算有。
 * 例如地獄石、終界石要鎬子，徒手挖得掉但不會掉東西，也慢很多。
 */
function hasHarvestTool(bot, block) {
    const tools = block.harvestTools;
    if (!tools || Object.keys(tools).length === 0) return true;
    return bot.inventory.items().some((item) => tools[item.type]);
}

/** 換上挖這個方塊最快的工具（十字鎬、斧頭…）；作物這類用手最快的就不換。 */
async function equipBestTool(bot, block) {
    const tool = bot.pathfinder && bot.pathfinder.bestHarvestTool(block);
    if (!tool || (bot.heldItem && bot.heldItem.type === tool.type)) return;
    await withTimeout(equipToHand(bot, tool), HARVEST_CONFIG.digTimeoutMs, '換工具逾時');
}

/** 拿起指定名稱的工具（已經拿在手上就不動）；身上沒有就回傳 false。 */
async function equipNamedTool(bot, name) {
    if (bot.heldItem && bot.heldItem.name === name) return true;
    const item = bot.inventory.items().find((it) => it.name === name);
    if (!item) return false;
    return withTimeout(equipToHand(bot, item), HARVEST_CONFIG.digTimeoutMs, '換工具逾時');
}

/** 撿起剛挖的那格附近的掉落物（搆不到的會走過去）。 */
async function collectDrops(bot, position, isActive) {
    await bot.waitForTicks(HARVEST_CONFIG.collectWaitTicks);
    const center = position.offset(0.5, 0.5, 0.5);
    const drops = Object.values(bot.entities)
        .filter((entity) => entity.name === 'item' && entity.position.distanceTo(center) <= HARVEST_CONFIG.collectRadius);
    for (const drop of drops) {
        if (!isActive() || !bot.entities[drop.id]) continue;
        if (drop.position.distanceTo(bot.entity.position) <= 1) continue; // 已經在撿取範圍內
        try {
            await walkNear(bot, drop.position.floored(), 0, HARVEST_CONFIG.collectTimeoutMs);
        } catch (err) {
            haltBot(bot);
        }
    }
}

/** 材料夠就一份一份合成，直到不夠為止。回傳合成了幾份。 */
/**
 * 材料夠就一批一批合成（每批最多 64 份），直到不夠為止。回傳合成了幾份。
 * 用自己點的背包合成（inventoryCraft.js），不用 bot.craft：這台伺服器上 bot.craft 會卡到逾時。
 * @param {{logLabel?: string, craftOnce?: (bot: object, recipe: object) => Promise<number>}} [options]
 *   craftOnce：合成一批、回傳做了幾份（給測試替換）
 */
// tableAvailable：有沒有工作台可用（預設看身上有沒有工作台，用隨身工作台）；合成區放了工作台時由 make 傳進來
async function craftAll(bot, itemName, { logLabel = label, craftOnce = craftInInventory, openTable = openPortableTable, tableCraft = craftInTable, tableAvailable = null } = {}) {
    const item = bot.registry.itemsByName[itemName];
    let crafted = 0;
    for (let i = 0; i < HARVEST_CONFIG.craftMaxPerRound; i++) {
        let [recipe] = bot.recipesFor(item.id, null, 1, null); // null：不用工作台，背包 2×2 就能合
        if (!recipe && (tableAvailable ? tableAvailable(bot) : hasItem(bot, PORTABLE_TABLE_CONFIG.item))) {
            [recipe] = bot.recipesFor(item.id, null, 1, true); // 3×3 配方：身上有工作台就用隨身工作台
        }
        if (!recipe) break;
        let made = 0;
        try {
            made = recipe.requiresTable
                ? await withTimeout(craftWithTable(bot, recipe, openTable, tableCraft, logLabel), HARVEST_CONFIG.craftTimeoutMs * 4, '合成逾時')
                : await withTimeout(craftOnce(bot, recipe), HARVEST_CONFIG.craftTimeoutMs, '合成逾時');
        } catch (err) {
            console.log(`⚠️ [${logLabel}] 合成 ${itemName} 失敗：${errorMessage(err)}`);
            if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
            break;
        }
        if (made === null) break; // 工作台打不開，已經印過原因
        if (!made) {
            console.log(`⚠️ [${logLabel}] 合成 ${itemName} 沒成功（結果格沒出現，材料已收回背包）`);
            // 背包 2×2 失敗的詳細狀態：每 30 秒最多印一次，免得洗版
            if (!recipe.requiresTable && craftOnce === craftInInventory && Date.now() - lastInventoryReportAt >= HARVEST_CONFIG.reportEveryMs) {
                lastInventoryReportAt = Date.now();
                console.log(`🔍 [${logLabel}] 背包合成失敗：${getLastInventoryCraftFailure() || '（沒有記下原因）'}`);
            }
            break;
        }
        crafted += made;
    }
    if (crafted > 0) console.log(`🔨 [${logLabel}] 合成了 ${crafted} 份 ${itemName}`);
    return crafted;
}

const hasItem = (bot, name) => bot.inventory.items().some((it) => it.name === name);

/**
 * 打開隨身工作台，打不開就走到附近別的平地（頭上空曠）再試，最多換 moves 次。
 * 原地等一陣子再按通常一樣打不開（實測：傳送到合成點後 Shift + 左鍵沒反應，60 秒後回來還是一樣），換個位置才有用。
 * 給離開定點去合成的時候用（那時候走開沒關係）；站定點採收時不要用，會被拉離定點。
 */
/**
 * 跟這一格（腳下那格）重疊的其他實體：玩家寫名字，其他寫種類。
 * 主人猜：別的玩家站在同一格時，蹲下左鍵會打不開工作台（兩個帳號都停在同一格待機），記下來對照。
 */
function entitiesOnSpot(bot, spot, radius = 0.9) {
    const self = bot.entity;
    return Object.values(bot.entities || {})
        .filter((e) => e && e !== self && e.position && e.id !== self.id
            && Math.abs(e.position.x - (spot.x + 0.5)) < radius && Math.abs(e.position.z - (spot.z + 0.5)) < radius
            && Math.abs(e.position.y - spot.y) < 2)
        .map((e) => (e.type === 'player' ? `玩家 ${e.username}` : e.displayName || e.name || e.type));
}

const othersText = (bot, spot) => {
    const others = entitiesOnSpot(bot, spot);
    return others.length ? `同一格還有 ${others.join('、')}` : '同一格沒有其他生物';
};

async function openTableMovingAround(bot, { logLabel = label, moves = 3, open = openPortableTable, walk = walkNear, spots = findOpenSpots } = {}) {
    let window = await open(bot);
    if (window || !hasItem(bot, PORTABLE_TABLE_CONFIG.item)) return window;
    const tried = new Set();
    for (let i = 0; i < moves; i++) {
        const here = bot.entity.position.floored();
        tried.add(`${here.x},${here.y},${here.z}`);
        const spot = spots(bot).find((p) => !tried.has(`${p.x},${p.y},${p.z}`) && entitiesOnSpot(bot, p).length === 0);
        if (!spot) {
            console.log(`⚠️ [${logLabel}] 工作台打不開，附近找不到別的平地可以換（在 (${here.x}, ${here.y}, ${here.z})，${othersText(bot, here)}）`);
            return null;
        }
        tried.add(`${spot.x},${spot.y},${spot.z}`);
        console.log(`🚶 [${logLabel}] 工作台在 (${here.x}, ${here.y}, ${here.z}) 打不開（${othersText(bot, here)}），走到 (${spot.x}, ${spot.y}, ${spot.z}) 再試（第 ${i + 1} 次）`);
        try {
            await walk(bot, new Vec3(spot.x, spot.y, spot.z), 0, HARVEST_CONFIG.collectTimeoutMs);
        } catch (err) {
            console.log(`⚠️ [${logLabel}] 走不到 (${spot.x}, ${spot.y}, ${spot.z})：${errorMessage(err)}`);
            continue;
        }
        window = await open(bot);
        if (window) {
            const at = bot.entity.position.floored();
            console.log(`✅ [${logLabel}] 換到 (${at.x}, ${at.y}, ${at.z}) 就打開工作台了（${othersText(bot, at)}）`);
            return window;
        }
    }
    return null;
}

let lastTableReportAt = 0;
let lastInventoryReportAt = 0;

/** 打開隨身工作台，一批接一批合成到材料不夠，再關掉視窗（關的時候背包內容會抄回 bot.inventory）。打不開回傳 null。 */
async function craftWithTable(bot, recipe, openTable, tableCraft, logLabel) {
    const window = await openTable(bot);
    if (!window) {
        console.log(`⚠️ [${logLabel}] 拿著工作台 Shift + 左鍵沒有打開工作台視窗`);
        return null;
    }
    try {
        const made = await tableCraft(bot, recipe, window);
        if (!made && Date.now() - lastTableReportAt >= HARVEST_CONFIG.reportEveryMs) {
            lastTableReportAt = Date.now();
            console.log(`🔍 [${logLabel}] 工作台合成失敗：${getLastCraftFailure() || `（沒有記下原因）視窗 ${window.type}；手上 ${bot.heldItem ? bot.heldItem.name : '空手'}`}`);
        }
        return made;
    } finally {
        // 伺服器可能重開過工作台視窗：關掉現在開著的那個（關的時候背包內容會抄回 bot.inventory）
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    }
}

/**
 * 終點條件：站在這格時，眼睛離方塊中心不超過 reach（伸手就採得到），不用真的貼到旁邊。
 * 歌萊株長得高、彼此擋住，「走到 3 格內」常常根本沒有位置可站，改成「搆得到就好」選擇多很多。
 */
class GoalReach {
    constructor(position, reach) {
        this.center = position.offset(0.5, 0.5, 0.5);
        this.reach = reach;
    }

    distance(node) {
        const dx = node.x + 0.5 - this.center.x;
        const dy = node.y + 1.62 - this.center.y;
        const dz = node.z + 0.5 - this.center.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    heuristic(node) {
        return Math.max(0, this.distance(node) - this.reach);
    }

    isEnd(node) {
        return this.distance(node) <= this.reach;
    }

    hasChanged() {
        return false;
    }

    isValid() {
        return true;
    }
}

/**
 * 走到搆得到目標的位置：先試著把整條路線算完再走（不會貼著牆撞），只算 planTimeoutMs；
 * 算不出完整路線（目標被別的植株圍住、長得太高…）就改成 pathfinder 邊算邊走，
 * 往目標靠近，走到搆得到就停；兩種都走不到才丟錯，這一格略過一陣子，先採別格。
 */
async function walkAround(bot, block, isActive, { wild = false } = {}) {
    const { x, y, z } = block.position;
    const goal = new GoalReach(block.position, HARVEST_CONFIG.walkReach);
    const result = await planAndWalk(bot, goal, isActive, { thinkTimeoutMs: HARVEST_CONFIG.planTimeoutMs, wild });
    if (result.ok || !isActive()) return;
    if (result.planned) throw new Error(`走不到 (${x}, ${y}, ${z})：${result.reason}`);
    try {
        await walkNear(bot, goal, 3, HARVEST_CONFIG.gotoTimeoutMs, { wild });
    } catch (err) {
        if (isActive() && !canReach(bot, block)) throw new Error(`走不到 (${x}, ${y}, ${z})：${errorMessage(err)}`);
    }
}

/** pathfinder 邊算邊走到目標附近；block 可以是方塊、座標，或直接給一個 goal。 */
async function walkNear(bot, block, range = 3, timeoutMs = HARVEST_CONFIG.gotoTimeoutMs, { wild = false } = {}) {
    const movements = new TaskMovements(bot);
    movements.canDig = false; // 不能挖：別把農場結構挖壞
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    if (wild) applyWild(movements, bot); // rtp 到荒野搞破壞：可以挖、墊，避開虛空和岩漿
    bot.pathfinder.setMovements(movements);
    try {
        let goal = block;
        if (!(block instanceof GoalReach)) {
            const { x, y, z } = block instanceof Vec3 ? block : block.position;
            goal = new GoalNear(x, y, z, range);
        }
        await withTimeout(bot.pathfinder.goto(goal), timeoutMs, 'GotoTimeout');
    } finally {
        bot.pathfinder.setMovements(safeMovements(bot)); // 還原成不挖不墊的預設（不是原廠設定）
    }
}

module.exports = { GoalReach, NEED_TOOL_EVENT, hasHarvestTool, startHarvestLoop, stopHarvestLoop, isMature, hasFruit, findTarget, isUnderFeet, craftAll, openTableMovingAround, entitiesOnSpot, randomTeleport, rtpStep, HARVEST_CONFIG };
