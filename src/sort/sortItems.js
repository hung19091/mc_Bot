// 自動分類倉儲：帶著身上的雜物 /homes storage 到地下倉儲區，廢裝備丟垃圾桶，其他每種物品裝進界伏盒、
// 放進那種物品專屬的箱子（倉儲清單 storage-map.json 記在哪一格）。
// 每格預設是小箱子（SORT.CHEST 'single'，27 個界伏盒，疊 3 層 81 個），改 'double' 每格放大箱子。
//
// 流程（每種物品）：
//   清單裡沒有 → 門口補給箱拿儲物箱、告示牌 → 走到下一個空格子放箱子、正面貼告示牌（物品名稱）→ 記進清單
//   走到箱子正面 → 盒裝混搭散裝（看最上層的箱子，見 planStep）：
//     空格超過一半 → 散裝直接放；剩一半以下 → 身上剩下的散裝裝界伏盒，箱子裡的散裝不動（有裝一半的先接著裝，
//     沒有用門口拿的空界伏盒；界伏盒放在旁邊地上、打開、放進去、用鎬敲回來）→ 放回箱子
//     最上層一半以上是界伏盒 → 往上多疊一個箱子放散裝；疊到 MAX_LAYERS 層都滿了就私訊主人該清理了
// 最後把多拿的儲物箱、告示牌、空界伏盒放回門口。
//
// 儲物箱、告示牌可以讓 BOT 自己做：門口放一箱櫻花原木（SUPPLY.wood）、旁邊一個工作台。要用時先看原木箱裡有沒有
// 上次多做的儲物箱、告示牌、木棍、木板，不夠才拿原木上工作台做；做多的（和沒用完的木板、木棍）做完放回原木箱。
// 沒有原木箱就照舊從「空箱子」「空告示牌」箱子拿現成的。
//
// 門口的補給箱和垃圾桶靠告示牌找：要同時寫 SIGN_OWNER 和 SORT.SUPPLY／SORT.TRASH_SIGN 的字
// （BOT 自己貼的物品告示牌不寫擁有者，不會被認錯）。垃圾桶可以是箱子、漏斗、木桶（下面接岩漿或仙人掌那種）。
const config = require('../../config');
const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { getSignText, findSignChest, openChestNearby, runChestTransaction } = require('../mining/signChest');
const { isViaItem, viaLabel } = require('../core/viaItems');
const { moveOffhandToInventory } = require('../mining/storage');
const { isProtectedItem } = require('../core/items');
const { zhName } = require('../core/itemNames');
const { equipToHand } = require('../task/equipItem');
const { syncInventory } = require('../task/inventoryCraft');
const { blinkTravel } = require('../core/blink');
const { ensureShard, currentShard } = require('../core/shard');
const { warpHome } = require('../task/home');
const { craftInTable, getLastCraftFailure } = require('../task/tableCraft');
const { openStationTable } = require('../make/makeItem');
const { sleep, withTimeout, haltBot, errorMessage, notifyMaster, waitForCondition } = require('../core/utils');
const { appendDailyLog } = require('../core/logFile');
const map = require('./sortMap');
const corner = require('./corner');
const { findSafeClickBlock, describeBlock } = require('../core/floorClick');
const { withSafeMovements } = require('./safeWalk');
const { acquireStorageLock } = require('./storageLock');
const { SHULKER_SLOTS, isShulker, shulkerContents, isEmptyShulker, shulkerRoom, holdsOnly, describeItem, describeItems } = require('./shulker');

const SORT_DEFAULTS = {
    COMMAND: '/homes storage',
    WAIT: 7,
    SHARD: null,             // 倉庫在第幾分流（例如 37）：出發前讀側邊欄，不在就 /ts 37 切過去；null 不管
    AUTO_SETUP: true,        // 這台電腦還沒有倉庫設定時，存倉前自動 sortsetup 一次（每次開機最多一次）
    ORIGIN: null,
    FACING: 'north',
    ROW_DIR: 'east',
    NEXT_ROW_DIR: 'south',
    CHEST: 'single',         // 每格放小箱子；'double' 放大箱子（佔 2 格寬，SPACING 建議 3）
    SPACING: 2,              // 小箱子 1 格 + 空 1 格（隔開才不會跟旁邊的合成大箱子）
    ROW_SPACING: 2,          // 一排箱子、一排走道
    PER_ROW: 10,
    ROWS: 10,
    MAX_LAYERS: 3,
    SUPPLY: { chest: '空箱子', sign: '空告示牌', shulker: '空界伏盒', wood: '櫻花原木', stash: '暫存區' },
    QUEUE_SIGN: '佇列區',    // 私訊 sortqueue：BOT 把這些箱子裡的雜物（含裝了東西的界伏盒）搬出來分類
    CRAFT_WOOD: 'cherry',    // 原木箱放哪種木頭：cherry → cherry_log、cherry_planks、cherry_sign
    TRASH_SIGN: '垃圾桶',
    MAP_FILE: 'storage-map.json',
    CORNER_BLOCK: 'emerald_block' // sortsetup 找的 L 型標記方塊（綠寶石方塊）
};

const SORT_TIMING = {
    signSearchDistance: 24,
    stashDrainRounds: 20,      // 暫存區箱子還有東西時，最多拿幾批出來分類
    signSearchCount: 1024,     // 倉儲區告示牌很多（每格一塊，16×17 格就超過 256），要多找一些才找得到門口的
    walkTimeoutMs: 20000,
    clickPauseMs: 250,
    openTimeoutMs: 5000,
    afterOpenMs: 500,
    placeSettleMs: 400,
    placeAttempts: 3,          // 放方塊被伺服器拒絕／沒回應時最多試幾次（常見原因：剛瞬移完伺服器那邊位置還沒對上）
    placeRetryWaitMs: 1500,    // 失敗後等這麼久（等伺服器把位置拉回來）再站好重放
    signEditWaitMs: 600,       // 放完告示牌等編輯畫面打開再寫字
    digTimeoutMs: 8000,
    pickupWaitMs: 3000,
    pickupTotalMs: 15000,
    reopenWaitMs: 1000,        // 箱子打不開時等這麼久再開一次
    signTries: 2,              // 貼告示牌被伺服器拒絕時最多試幾次
    signVerifyMs: 2000,        // 寫完字最多等這麼久，讀回來確認告示牌真的有字
    signRetryWaitMs: 1000,     // 貼失敗後等這麼久再貼
    batchSpareSlots: 2,        // 一次做一組儲物箱時，背包至少留幾格（木板、成品要放）
    stackTries: 2,             // 廢土堆疊：同一種物品試幾次沒反應就標成不能堆疊
    stackWaitMs: 1500,         // 堆疊後等這麼久看背包有沒有合併      // 敲掉界伏盒後最多追掉落物這麼久（會走過去好幾次）
    maxShulkersPerTrip: 4,
    maxRoundsPerItem: 80,      // 一種物品最多來回幾次（防止卡在迴圈）
    pickaxeMinDurability: 20,  // 鎬子剩下耐久少於這個就先去裝備區換一把（敲一次界伏盒用 1）
    tableSearchDistance: 8,    // 原木箱旁邊的工作台：離 BOT（站在門口）多遠內算數
    queueMaxRounds: 300,
    maxSignFixes: 10,          // 每趟收尾最多補貼幾個沒貼到的告示牌       // sortqueue 最多來回幾輪（防止卡在迴圈）
    lockWaitMs: 10 * 60 * 1000, // 另一隻 BOT 在用地下倉儲時最多等多久（同一台電腦）
    lockPollMs: 3000,
    denialWindowMs: 5000,      // 放方塊失敗前幾秒內伺服器說「沒有許可」就附在錯誤裡
    workSlots: 4               // 分類要空的背包格數（做箱子、告示牌的原木木板木棍，放儲物箱、告示牌、界伏盒）
};

const CONTAINER_NAMES = new Set(['chest', 'trapped_chest', 'barrel', 'hopper', 'dropper']);
const UP = new Vec3(0, 1, 0);
const SUPPLY_LABELS = { chest: '儲物箱', sign: '告示牌', shulker: '空界伏盒' };  // 原木箱見 supplyFromWood

// 怪物掉的廢裝：皮、鐵、金、鎖鏈盔甲；木、石、鐵、金的劍、斧、鋤（鎬和鏟是 BOT 自己要用的，不丟）
const JUNK_PATTERN = /^((leather|iron|golden|chainmail)_(helmet|chestplate|leggings|boots)|(wooden|stone|iron|golden)_(sword|axe|hoe))$/;

/** config 的 SORT 設定（不含 sortsetup 存的 layout）。 */
function configSettings() {
    const custom = config.SORT || {};
    return { ...SORT_DEFAULTS, ...custom, SUPPLY: { ...SORT_DEFAULTS.SUPPLY, ...(custom.SUPPLY || {}) } };
}

/** 倉儲清單裡 sortsetup 存的格子設定；沒有（或檔案壞了）回傳 null。 */
function savedLayout(s) {
    try {
        return map.loadMap(map.mapPath(s)).layout || null;
    } catch (err) {
        return null;
    }
}

/** 實際用的設定：config 有填 ORIGIN 就照 config（手動）；沒填就用 sortsetup 從 L 型算的格子。 */
function settings() {
    const s = configSettings();
    if (Array.isArray(s.ORIGIN)) return s;
    const layout = savedLayout(s);
    // 分流：config 有寫照 config，沒寫用 sortsetup 時記下的（另一台電腦不用再設定）
    return layout ? { ...s, ...layout, SHARD: s.SHARD || layout.SHARD || null } : s;
}

/** 有格子設定（config 填了 ORIGIN，或私訊過 sortsetup）才用分類倉儲；沒有照舊塞倉儲區箱子。 */
const sortEnabled = () => Array.isArray(settings().ORIGIN);

/**
 * 倉儲清單記了箱子的物品（Set）：任務缺東西時先看這裡決定要不要去地下倉儲，不用傳送過去才發現沒有。
 * 還沒設定分類倉儲、清單讀不了回傳 null。有箱子不代表箱子裡還有貨（拿了才知道）。
 */
function storedItemNames() {
    try {
        const s = settings();
        if (!Array.isArray(s.ORIGIN)) return null;
        return new Set(Object.keys(map.loadMap(map.mapPath(s)).items || {}));
    } catch {
        return null;
    }
}

const isSignItem = (name) => /_sign$/.test(name) && !/hanging/.test(name);
const isJunk = (item) => JUNK_PATTERN.test(item.name) && !isProtectedItem(item.name);
/** 補給品：儲物箱、告示牌、空界伏盒（做完放回門口，不分類）。 */
const supplyKind = (item) => (item.name === 'chest' ? 'chest' : isSignItem(item.name) ? 'sign' : isEmptyShulker(item) ? 'shulker' : null);
/**
 * 要分類的：不是 BOT 自己要用的、不是廢裝、不是補給品、不是界伏盒。
 * 伺服器換過的新版物品（例如張開的擬目花，BOT 看到的是火把花）照 ID 跟替身放同一箱，告示牌加註「（混裝）」。
 */
const isSortable = (item) => !isProtectedItem(item.name) && !isJunk(item) && !supplyKind(item) && !isShulker(item.name);
const MIXED_MARK = '（混裝）';
/** 背包裡 ID 是 name、其實是伺服器換過的新版物品的數量。 */
const viaCount = (bot, name) => items(bot).filter((it) => it.name === name && isViaItem(it)).reduce((sum, it) => sum + it.count, 0);

const items = (bot) => bot.inventory.items();
const countOf = (bot, name) => items(bot).filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
const stackSize = (bot, name) => (bot.registry.itemsByName[name] && bot.registry.itemsByName[name].stackSize) || 64;
const posText = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`;
// 空氣；光源方塊（light，看不見、沒碰撞，放方塊會直接蓋掉）也算
const isAir = (block) => Boolean(block) && /^((cave_|void_)?air|light)$/.test(block.name);
const isSolid = (block) => Boolean(block) && block.boundingBox === 'block';
// 可以當地板放界伏盒的方塊：實心，而且不是箱子、界伏盒、工作台之類（不然會選到箱子上面那格）
const isFloor = (block) => isSolid(block) && !CONTAINER_NAMES.has(block.name) && !isShulker(block.name)
    && !/chest|table|furnace|barrel|anvil|sign|bed|door|slab|stairs/.test(block.name);

/** 身上裝了 name、還裝得下的界伏盒（沒有回傳 undefined）。 */
const heldPartial = (bot, name) => items(bot).find((it) => holdsOnly(it, name) && shulkerRoom(shulkerContents(it), name, stackSize(bot, name)) > 0);
/** 身上裝滿 name 的界伏盒。 */
const heldFull = (bot, name) => items(bot).find((it) => holdsOnly(it, name) && shulkerRoom(shulkerContents(it), name, stackSize(bot, name)) === 0);
const shulkersWith = (bot, name) => items(bot).filter((it) => holdsOnly(it, name)).length;
const shulkerTotal = (bot) => items(bot).filter((it) => isShulker(it.name)).length;
const countKind = (bot, kind) => items(bot).filter((it) => supplyKind(it) === kind).reduce((sum, it) => sum + it.count, 0);

/** 視窗裡「玩家背包」那段符合條件的格子（給 Shift 點用）。 */
function windowInventorySlots(window, predicate) {
    const slots = [];
    for (let i = window.inventoryStart; i < window.inventoryEnd; i++) {
        const item = window.slots[i];
        if (item && predicate(item)) slots.push(i);
    }
    return slots;
}

async function shiftClick(bot, slot) {
    await Promise.race([bot.clickWindow(slot, 0, 1).catch(() => {}), sleep(SORT_TIMING.clickPauseMs * 4)]);
    await sleep(SORT_TIMING.clickPauseMs);
}

const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]];
// 比對告示牌時去掉空白：字分在兩行（「空界」「伏盒」）讀出來中間會多一個空白
const squash = (text) => String(text).replace(/\s+/g, '');

function nearbySigns(bot) {
    const signIds = bot.registry.blocksArray.filter((block) => block.name.includes('sign')).map((block) => block.id);
    return bot.findBlocks({ matching: signIds, maxDistance: SORT_TIMING.signSearchDistance, count: SORT_TIMING.signSearchCount });
}

/** 告示牌旁邊（上下左右前後）的容器方塊；沒有回傳 null。 */
function containerBeside(bot, pos) {
    for (const offset of NEIGHBOURS) {
        const block = bot.blockAt(pos.offset(...offset));
        if (block && CONTAINER_NAMES.has(block.name)) return block;
    }
    return null;
}

/** 附近寫了「SIGN_OWNER + keyword」的告示牌旁邊的容器方塊座標（找不到回傳 null）。 */
function findOwnerContainer(bot, keyword) {
    for (const pos of nearbySigns(bot)) {
        const text = squash(getSignText(bot.blockAt(pos)));
        if (!text.includes(squash(keyword)) || (config.SIGN_OWNER && !text.includes(squash(config.SIGN_OWNER)))) continue;
        const block = containerBeside(bot, pos);
        if (block) return block.position.clone();
    }
    return null;
}

/**
 * 找不到門口箱子時的現場：BOT 在哪、附近最近的幾塊告示牌寫什麼、旁邊有沒有箱子，方便看是字不對、太遠還是沒貼在箱子上。
 */
function describeNearbySigns(bot) {
    const here = bot.entity.position;
    const signs = nearbySigns(bot).sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    const where = `BOT 在 ${posText(here.floored())}`;
    if (signs.length === 0) return `${where}，附近 ${SORT_TIMING.signSearchDistance} 格內一塊告示牌都沒有（傳送沒到，或區塊還沒載入）`;
    const shown = signs.slice(0, 8).map((pos) => {
        const text = getSignText(bot.blockAt(pos)).trim() || '（空白）';
        const box = containerBeside(bot, pos);
        return `${posText(pos)}「${text.slice(0, 30)}」${box ? `旁邊是${zhName(box.name)}` : '旁邊沒有箱子'}`;
    });
    return `${where}，附近 ${signs.length} 塊告示牌，最近的：${shown.join('；')}`;
}

/** 門口的工作台（BOT 附近 tableSearchDistance 格內），沒有回傳 null。 */
function findTable(bot) {
    const table = bot.registry.blocksByName.crafting_table;
    const block = table && bot.findBlock({ matching: table.id, maxDistance: SORT_TIMING.tableSearchDistance });
    return block ? block.position.clone() : null;
}

/** 走到 pos 那一格站好（不挖、不墊方塊）。站到了（或已經在旁邊 1.5 格內）回傳 true。 */
async function walkTo(ctx, pos) {
    const { bot } = ctx;
    const center = pos.offset(0.5, 0, 0.5);
    if (bot.entity.position.distanceTo(center) <= 1) return true;
    const goal = new goals.GoalBlock(pos.x, pos.y, pos.z);
    try {
        await withSafeMovements(bot, async (movements) => {
            haltBot(bot);
            // 開了瞬移：照路線平的那幾段瞬移，上下樓梯走路；沒開（或被伺服器拉回過）就整段衝刺走路
            const blink = await blinkTravel(bot, goal, { movements, isActive: ctx.isActive, label: '倉儲瞬移' });
            if (!blink.arrived && ctx.isActive()) {
                await withTimeout(bot.pathfinder.goto(goal), SORT_TIMING.walkTimeoutMs, '走路逾時');
            }
        });
    } catch (err) {
        if (ctx.isActive()) console.log(`⚠️ [分類] 走到 ${posText(pos)} 失敗：${errorMessage(err)}`);
    } finally {
        haltBot(bot);
    }
    return bot.entity.position.distanceTo(center) <= 1.5;
}

/** 兩個物品內容一樣（界伏盒比裡面裝的東西，其他物品只看種類）。 */
function sameContents(a, b) {
    if (!isShulker(a.name)) return true;
    return JSON.stringify(shulkerContents(a)) === JSON.stringify(shulkerContents(b));
}

/** 拿著 item 蹲下右鍵 ref 的 face 面放方塊（蹲著才不會打開箱子）。 */
async function placeItem(bot, item, ref, face, { walk } = {}) {
    const target = ref.position.plus(face);
    const stand = bot.entity.position.floored(); // 呼叫的時候應該已經站好了；被伺服器拉走就走回這裡
    let pulledBack = false;
    const onForcedMove = () => { pulledBack = true; };
    if (typeof bot.on === 'function') bot.on('forcedMove', onForcedMove);
    try {
        for (let attempt = 1; ; attempt++) {
            const current = items(bot).find((it) => it.type === item.type && sameContents(it, item)) || item;
            let held = await equipToHand(bot, current);
            if (!held) {
                // 剛從箱子拿出來的東西：背包跟伺服器還沒對上（格子位置不對），對一次再找同一樣東西重拿
                await syncInventory(bot);
                const same = items(bot).find((it) => it.type === item.type && sameContents(it, item));
                if (same) held = await equipToHand(bot, same);
            }
            if (!held) throw new Error(`沒辦法把 ${item.name} 拿到手上`);
            try {
                bot.setControlState('sneak', true);
                await sleep(150);
                await bot.placeBlock(ref, face);
                break;
            } catch (err) {
                // 伺服器回得慢：其實放下去了
                if (!isAir(bot.blockAt(target))) break;
                if (attempt >= SORT_TIMING.placeAttempts) throw err;
                console.log(`⚠️ [分類] 在 ${posText(target)} 放 ${zhName(item.name)} 沒成功（${errorMessage(err)}），`
                    + `可能是剛瞬移完伺服器那邊位置還沒對上，等一下站好再放（第 ${attempt} 次）`);
            } finally {
                bot.setControlState('sneak', false);
            }
            // 等伺服器把位置拉回來（拉回來會觸發 forcedMove），再走回原本站的地方
            await waitForCondition(() => pulledBack, SORT_TIMING.placeRetryWaitMs, () => false, 100);
            if (pulledBack) console.log(`↩️ [分類] 伺服器把 BOT 位置改到 ${posText(bot.entity.position.floored())}，走回 ${posText(stand)} 再放`);
            pulledBack = false;
            if (walk) await walk(stand);
            if (!isAir(bot.blockAt(target))) break;
        }
    } finally {
        if (typeof bot.removeListener === 'function') bot.removeListener('forcedMove', onForcedMove);
    }
    await sleep(SORT_TIMING.placeSettleMs);
}

// ── 門口：補給、垃圾桶 ──────────────────────────────────────────────

/**
 * 從門口補給箱拿 kind（chest／sign／shulker）到身上至少有 want 個（背包空間不夠就少拿，至少 1 個）。
 * @returns {Promise<string|null>} 拿不到的原因
 */
async function takeSupply(ctx, kind, want) {
    const { bot } = ctx;
    const label = SUPPLY_LABELS[kind];
    const have = countKind(bot, kind);
    if (have >= want) return null;
    if (kind !== 'shulker' && ctx.places.wood) return supplyFromWood(ctx, kind, want);
    const pos = ctx.places[kind];
    if (!pos) {
        return kind === 'shulker'
            ? `門口找不到「${config.SIGN_OWNER} ${ctx.s.SUPPLY.shulker}」告示牌的箱子`
            : `門口找不到「${config.SIGN_OWNER} ${ctx.s.SUPPLY.wood}」（或「${ctx.s.SUPPLY[kind]}」）告示牌的箱子`;
    }
    const block = bot.blockAt(pos);
    const room = bot.inventory.emptySlotCount();
    // 界伏盒一個佔一格；箱子、告示牌疊在一起，一格就夠
    const amount = kind === 'shulker' ? Math.min(want - have, Math.max(0, room - 1)) : want - have;
    if (room === 0 || amount <= 0) return `背包沒有空格拿${label}`;
    const result = await runChestTransaction(bot, block, {
        label: `分類拿${label}`,
        isCancelled: () => !ctx.isActive(),
        isDone: () => countKind(bot, kind) > have,
        work: async (chest) => {
            const inChest = chest.slots.slice(0, chest.inventoryStart).map((item, slot) => (item ? { item, slot } : null)).filter((x) => x && supplyKind(x.item) === kind);
            if (inChest.length === 0) return `門口「${ctx.s.SUPPLY[kind]}」箱子沒有${label}了`;
            if (kind === 'shulker') {
                for (const { slot } of inChest.slice(0, amount)) await shiftClick(bot, slot);
            } else {
                await chest.withdraw(inChest[0].item.type, null, Math.min(amount, inChest.reduce((sum, x) => sum + (x.item.type === inChest[0].item.type ? x.item.count : 0), 0)));
            }
            console.log(`📥 [分類] 從門口拿${label}（要 ${amount} 個）`);
            return undefined;
        }
    });
    if (!result.ok && result.reason !== 'unverified') return result.reason === 'cancelled' ? 'cancelled' : `拿${label}失敗：${result.reason}`;
    return countKind(bot, kind) > have ? null : `拿${label}失敗（伺服器沒有給）`;
}

// ── 門口：原木箱 + 工作台，自己做儲物箱、告示牌 ─────────────────────

/** 原木箱用的木頭：cherry → { log: cherry_log, planks: cherry_planks, sign: cherry_sign }。 */
const woodNames = (s) => ({ log: `${s.CRAFT_WOOD}_log`, planks: `${s.CRAFT_WOOD}_planks`, sign: `${s.CRAFT_WOOD}_sign` });
const countWhere = (bot, predicate) => items(bot).filter(predicate).reduce((sum, it) => sum + it.count, 0);

/**
 * 做 crafts 份要幾個木板（木棍一份 2 片、告示牌 6 片、儲物箱 8 片）、扣掉身上已有的還要拿幾個原木（一個原木 4 片）。
 * @returns {{planks: number, logs: number}}
 */
function woodNeed(crafts, planksEach, planksHave) {
    const planks = Math.max(0, crafts * planksEach - planksHave);
    return { planks, logs: Math.ceil(planks / 4) };
}

/** 從原木箱拿符合 predicate 的東西，最多 amount 個（箱子裡不夠就有多少拿多少）。回傳實際拿到幾個。 */
const takeFromWoodBox = (ctx, predicate, amount, label) => takeFromBox(ctx, ctx.places.wood, ctx.s.SUPPLY.wood, predicate, amount, label);

/** 從 pos 的箱子（boxName 是告示牌的字，印訊息用）拿符合 predicate 的東西，最多 amount 個。回傳實際拿到幾個。 */
async function takeFromBox(ctx, pos, boxName, predicate, amount, label) {
    const { bot } = ctx;
    if (amount <= 0 || !pos) return 0;
    const before = countWhere(bot, predicate);
    const start = snapshot(bot);
    let expected = 0;
    const result = await runChestTransaction(bot, bot.blockAt(pos), {
        label: `分類拿${label}`,
        isCancelled: () => !ctx.isActive(),
        isDone: () => countWhere(bot, predicate) >= before + expected,
        work: async (chest) => {
            const inChest = chest.slots.slice(0, chest.inventoryStart).filter((it) => it && predicate(it));
            if (inChest.length === 0) return 'none';
            let left = Math.min(amount, inChest.reduce((sum, it) => sum + it.count, 0));
            expected = left;
            // 不同種類（例如不同木頭的告示牌）分開拿
            for (const type of [...new Set(inChest.map((it) => it.type))]) {
                if (left <= 0) break;
                const have = inChest.filter((it) => it.type === type).reduce((sum, it) => sum + it.count, 0);
                const take = Math.min(left, have);
                await chest.withdraw(type, null, take);
                left -= take;
            }
            return undefined;
        }
    });
    const got = countWhere(bot, predicate) - before;
    ledger(ctx, `「${boxName}」${posText(pos)}`, start);
    if (got > 0) console.log(`📥 [分類] 從門口「${boxName}」箱子拿${label} ${got} 個`);
    else if (result.reason && !['none', 'cancelled'].includes(result.reason)) console.log(`⚠️ [分類] 從「${boxName}」箱子拿${label}失敗：${result.reason}`);
    return got;
}

/** 用門口的工作台做 product：只挑材料全在 allowed 裡的配方（不會把身上要分類的別種木板拿去用）。回傳做了幾份。 */
async function craftAtTable(ctx, product, allowed) {
    const { bot } = ctx;
    const item = bot.registry.itemsByName[product];
    if (!item) throw new Error(`沒有 ${product} 這種物品`);
    const recipe = bot.recipesAll(item.id, null, true).find((r) => r.delta.every((d) => d.count >= 0 || allowed.includes(bot.registry.items[d.id].name)));
    if (!recipe) throw new Error(`找不到用 ${allowed.join('、')} 做 ${product} 的配方`);
    // 偶爾點了工作台沒反應、或擺完材料結果格沒出現（伺服器 LAG）：關掉重開再做一次
    for (let attempt = 1; attempt <= 2; attempt++) {
        let window = await openStationTable(bot, bot.blockAt(ctx.places.table));
        if (!window && ctx.isActive()) {
            await sleep(1000);
            window = await openStationTable(bot, bot.blockAt(ctx.places.table));
        }
        if (!window) throw new Error(`門口的工作台 ${posText(ctx.places.table)} 打不開`);
        let made = 0;
        try {
            made = await craftInTable(bot, recipe, window, 4);
        } finally {
            if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
            await sleep(SORT_TIMING.clickPauseMs);
        }
        if (made > 0 || !ctx.isActive()) return made;
        if (attempt === 1) {
            console.log(`🔁 [分類] 做 ${zhName(product)} 沒成功（${getLastCraftFailure() || '沒有記下原因'}），重開工作台再試一次`);
            await syncInventory(bot);
            await sleep(1000);
        }
    }
    return 0;
}

/**
 * 做 crafts 份 product（每份 planksEach 片木板）：木板不夠先從原木箱拿木板，再不夠拿原木做木板。
 * 遊戲的合成會把身上能用的材料一次用光（做木棍會把木板全做成木棍），所以每一段只拿這一段要用的原木。
 * @returns {Promise<string|null>} 做不出來的原因
 */
async function craftFromPlanks(ctx, product, crafts, planksEach) {
    const { bot } = ctx;
    const wood = woodNames(ctx.s);
    let need = woodNeed(crafts, planksEach, countOf(bot, wood.planks));
    if (need.planks > 0) {
        await deps.takeFromWoodBox(ctx, (it) => it.name === wood.planks, need.planks, zhName(wood.planks));
        need = woodNeed(crafts, planksEach, countOf(bot, wood.planks));
    }
    if (need.logs > 0) {
        await deps.takeFromWoodBox(ctx, (it) => it.name === wood.log, need.logs, zhName(wood.log));
        if (!ctx.isActive()) return 'cancelled';
        if (countOf(bot, wood.log) === 0) return `門口「${ctx.s.SUPPLY.wood}」箱子沒有${zhName(wood.log)}了`;
        await deps.craftAtTable(ctx, wood.planks, [wood.log]);
        if (countOf(bot, wood.planks) < crafts * planksEach) {
            return `${zhName(wood.planks)}不夠做 ${crafts} 份${zhName(product)}（有 ${countOf(bot, wood.planks)} 片，原木不夠或合成失敗：${getLastCraftFailure() || '沒有記下原因'}）`;
        }
    }
    if (!ctx.isActive()) return 'cancelled';
    const made = await deps.craftAtTable(ctx, product, [wood.planks, 'stick']);
    if (!made) return `用工作台做${zhName(product)}失敗：${getLastCraftFailure() || '沒有記下原因'}`;
    console.log(`🔨 [分類] 用工作台做了 ${made} 份${zhName(product)}`);
    return null;
}

// 測試換得掉的部分（開箱、開工作台）
const deps = { takeFromWoodBox, craftAtTable, returnWood: (ctx) => returnWood(ctx), placeItem: (...args) => placeItem(...args), syncInventory: (bot) => syncInventory(bot), lagCheckMs: 1500,
    digBlock: (bot, block) => withTimeout(bot.dig(block, true), SORT_TIMING.digTimeoutMs, '敲告示牌逾時'),
    chestTransaction: (...args) => runChestTransaction(...args), shiftClick: (...args) => shiftClick(...args), sortNames: (...args) => sortNames(...args),
    // 倉庫拿東西（takeItemHere）用到的，測試換得掉
    placeShulker: (...args) => placeShulker(...args), breakShulker: (...args) => breakAndCollectShulker(...args),
    depositShulker: (...args) => depositShulker(...args), walkTo: (...args) => walkTo(...args) };

/** 記下補給過程中木頭材料多了多少（拿的、做的），做完只把這些放回原木箱，身上本來要分類的不動。 */
async function trackWood(ctx, work) {
    const wood = woodNames(ctx.s);
    const names = [wood.log, wood.planks, 'stick'];
    const before = names.map((name) => countOf(ctx.bot, name));
    try {
        return await work();
    } finally {
        names.forEach((name, i) => { ctx.woodExtra[name] = (ctx.woodExtra[name] || 0) + countOf(ctx.bot, name) - before[i]; });
    }
}

/**
 * 原木箱沒有現成的了，要做的話一次做多少個：一組（儲物箱 64、告示牌 16，照一疊的上限），
 * 但不超過背包空格做得出來的量；至少做這次缺的 short 個。
 * 儲物箱每個 8 片木板（做的時候木板最多佔 n/8 疊），告示牌每 3 個要 6 片木板＋1 根木棍，量小不用算。
 */
function batchSize(kind, short, stack, freeSlots) {
    if (kind === 'chest') return Math.max(short, Math.min(stack, Math.max(0, freeSlots - SORT_TIMING.batchSpareSlots) * 8));
    return Math.max(short, stack);
}

/**
 * 儲物箱／告示牌從原木箱拿現成的；原木箱已經沒有了，就自己一次做一組（batchSize），做多的收尾時放回原木箱，
 * 下次直接拿。原木不夠做一整組就只做這次缺的。
 * @returns {Promise<string|null>} 拿不到的原因
 */
async function supplyFromWood(ctx, kind, want) {
    const { bot } = ctx;
    const label = SUPPLY_LABELS[kind];
    if (bot.inventory.emptySlotCount() === 0) return `背包沒有空格拿${label}（原木箱也放不下暫放的東西？）`;
    const isKind = (it) => supplyKind(it) === kind;
    await deps.takeFromWoodBox(ctx, isKind, want - countKind(bot, kind), label);
    if (!ctx.isActive()) return 'cancelled';
    const short = want - countKind(bot, kind);
    if (short <= 0) return null;
    // 原木箱拿完還不夠 = 箱子裡沒有現成的了：一次做一組
    const product = kind === 'chest' ? 'chest' : woodNames(ctx.s).sign;
    const amount = batchSize(kind, short, stackSize(bot, product), bot.inventory.emptySlotCount());
    if (amount > short) console.log(`🔨 [分類] 「${ctx.s.SUPPLY.wood}」箱子沒有現成的${label}了，一次做 ${amount} 個（這次要 ${short} 個，多的收尾放回去）`);
    if (!ctx.places.table) return `門口「${ctx.s.SUPPLY.wood}」箱子沒有現成的${label}，附近 ${SORT_TIMING.tableSearchDistance} 格也找不到工作台可以做`;

    const make = (count) => trackWood(ctx, async () => {
        if (kind === 'chest') return craftFromPlanks(ctx, 'chest', count, 8);
        const crafts = Math.ceil(count / 3);
        if (countOf(bot, 'stick') < crafts) await deps.takeFromWoodBox(ctx, (it) => it.name === 'stick', crafts - countOf(bot, 'stick'), '木棍');
        if (countOf(bot, 'stick') < crafts) {
            const stickFailed = await craftFromPlanks(ctx, 'stick', Math.ceil((crafts - countOf(bot, 'stick')) / 4), 2);
            if (stickFailed) return stickFailed;
        }
        return craftFromPlanks(ctx, woodNames(ctx.s).sign, crafts, 6);
    });
    let failed;
    try {
        failed = await make(amount);
        // 原木不夠做一整組：只做這次缺的（拿到的木板、原木還在身上，會先用）
        if (failed && failed !== 'cancelled' && amount > short && countKind(bot, kind) < want && ctx.isActive()) {
            console.log(`⚠️ [分類] 一次做 ${amount} 個${label}做不成（${failed}），改成只做這次要的 ${want - countKind(bot, kind)} 個`);
            failed = await make(want - countKind(bot, kind));
        }
    } catch (err) {
        failed = errorMessage(err);
    }
    // 沒用完的木板、木棍馬上放回原木箱，不要佔著背包格子（後面還要放界伏盒）
    if (ctx.isActive()) await deps.returnWood(ctx);
    if (failed) return failed === 'cancelled' ? failed : `做${label}失敗：${failed}`;
    return countKind(bot, kind) >= want ? null : `做${label}失敗（做完身上還是只有 ${countKind(bot, kind)} 個）`;
}

/** 補到身上有 need 的量：{ chest, sign, shulker }。回傳 { stop } 或 null。 */
async function ensureSupply(ctx, need) {
    for (const kind of ['chest', 'sign', 'shulker']) {
        if (!need[kind]) continue;
        const reason = await takeSupply(ctx, kind, need[kind]);
        if (reason) return { stop: reason };
        if (!ctx.isActive()) return { stop: 'cancelled' };
    }
    return null;
}

// ── 倉儲進出帳（logs/倉儲進出/日期.txt）──────────────────────────────
// 每一趟記：帶來什麼、每一步放進／拿出哪裡什麼（界伏盒列出裡面裝的前 5 種）、帶走什麼。懷疑少東西時查得到去哪了。

/** 身上物品的快照（之後拿來比較多了／少了什麼）。 */
const snapshot = (bot) => items(bot).map((it) => ({ name: it.name, count: it.count, nbt: it.nbt }));

/**
 * 兩次快照差在哪：一般物品同種合併算數量差，界伏盒照內容一個一個比。
 * @returns {{gone: string, got: string}} 少了的、多了的（LOG 寫法，沒有是 ''）
 */
function itemsDelta(before, after) {
    const totals = (list) => {
        const map = new Map();
        for (const it of list) if (!isShulker(it.name)) map.set(it.name, (map.get(it.name) || 0) + it.count);
        return map;
    };
    const boxes = (list) => list.filter((it) => isShulker(it.name)).map((it) => describeItem(it));
    const a = totals(before);
    const b = totals(after);
    const gone = [];
    const got = [];
    for (const name of new Set([...a.keys(), ...b.keys()])) {
        const diff = (b.get(name) || 0) - (a.get(name) || 0);
        if (diff < 0) gone.push(`${zhName(name)}×${-diff}`);
        if (diff > 0) got.push(`${zhName(name)}×${diff}`);
    }
    const left = boxes(after);
    for (const text of boxes(before)) {
        const i = left.indexOf(text);
        if (i >= 0) left.splice(i, 1);
        else gone.push(text);
    }
    got.push(...left);
    return { gone: gone.join('、'), got: got.join('、') };
}

/** 記一筆帳：比較 before 和現在身上，少了的寫「放進 where」、多了的寫「從 where 拿」。 */
function ledger(ctx, where, before) {
    if (!ctx.ledger) return;
    const { gone, got } = itemsDelta(before, snapshot(ctx.bot));
    if (gone) ctx.ledger.push(`📥 放進${where}：${gone}`);
    if (got) ctx.ledger.push(`📤 從${where}拿：${got}`);
}

/** 這一趟寫進倉儲進出帳（有到倉庫、而且有動到東西才寫）。 */
function writeLedger(ctx, label) {
    if (!ctx.arrived || !ctx.ledger) return;
    const end = snapshot(ctx.bot);
    const { gone, got } = itemsDelta(ctx.startItems, end);
    if (ctx.ledger.length === 0 && !gone && !got) return;
    appendDailyLog('倉儲進出', [
        `===== ${label} =====`,
        `🎒 帶來：${describeItems(ctx.startItems)}`,
        ...ctx.ledger,
        `🎒 帶走：${describeItems(end)}`
    ]);
}

/** 把 predicate 符合的東西全部 Shift 點進 pos 的容器。回傳放進去幾疊。 */
async function putAllInto(ctx, pos, predicate, label) {
    const { bot } = ctx;
    const before = items(bot).filter(predicate).length;
    if (before === 0 || !pos) return 0;
    const start = snapshot(bot);
    await runChestTransaction(bot, bot.blockAt(pos), {
        label,
        isCancelled: () => !ctx.isActive(),
        isDone: () => items(bot).filter(predicate).length === 0,
        work: async (chest) => {
            for (const slot of windowInventorySlots(chest, predicate)) await shiftClick(bot, slot);
            return undefined;
        }
    });
    ledger(ctx, `「${String(label).replace(/^分類/, '')}」${posText(pos)}`, start);
    return before - items(bot).filter(predicate).length;
}

async function throwJunk(ctx) {
    const junk = items(ctx.bot).filter(isJunk);
    if (junk.length === 0) return;
    if (!ctx.places.trash) {
        ctx.notes.push(`找不到「${config.SIGN_OWNER} ${ctx.s.TRASH_SIGN}」告示牌，廢裝備先留在身上`);
        return;
    }
    const names = junk.map((it) => zhName(it.name));
    const put = await putAllInto(ctx, ctx.places.trash, isJunk, '分類丟垃圾');
    console.log(`🗑️ [分類] 丟垃圾桶 ${put} 件：${names.join('、')}`);
}

/**
 * 挑要暫放的物品：整種一起（之後拿回來才好一次分類），疊數最少的先，湊到空出 need 格。木頭材料不挑（做箱子要用）。
 * @returns {Array<{name: string, count: number, stacks: number}>}
 */
function pickStash(sortable, need, wood) {
    const groups = new Map();
    for (const it of sortable) {
        if ([wood.log, wood.planks, 'stick'].includes(it.name)) continue;
        const g = groups.get(it.name) || { name: it.name, count: 0, stacks: 0 };
        g.count += it.count;
        g.stacks += 1;
        groups.set(it.name, g);
    }
    const picked = [];
    let freed = 0;
    for (const g of [...groups.values()].sort((a, b) => a.stacks - b.stacks)) {
        if (freed >= need) break;
        picked.push(g);
        freed += g.stacks;
    }
    return picked;
}

/**
 * 背包太滿（空格少於 workSlots）沒辦法做箱子、告示牌：挑疊數最少的幾種物品整種先暫放進原木箱，
 * 等其他東西分類完、背包空出來再拿回來分類（見 sortInventory）。回傳暫放了哪些 { name, count }。
 */
async function stashForRoom(ctx) {
    const { bot, s } = ctx;
    const need = SORT_TIMING.workSlots - bot.inventory.emptySlotCount();
    const target = stashPlace(ctx);
    if (need <= 0 || !target) return [];
    const picked = pickStash(items(bot).filter(isSortable), need, woodNames(s));
    if (picked.length === 0) return [];
    const names = new Set(picked.map((g) => g.name));
    const put = await putAllInto(ctx, target, (it) => names.has(it.name), '分類暫放');
    if (put > 0) ctx.stashEmpty = false;
    const stashed = picked.filter((g) => countOf(bot, g.name) < g.count).map((g) => ({ name: g.name, count: g.count - countOf(bot, g.name) }));
    if (put > 0) console.log(`📦 [分類] 背包太滿，先把 ${stashed.map((g) => `${zhName(g.name)}×${g.count}`).join('、')} 暫放進「${stashLabel(ctx)}」箱子，其他分類完再拿回來`);
    if (bot.inventory.emptySlotCount() < SORT_TIMING.workSlots) console.log(`⚠️ [分類] 「${stashLabel(ctx)}」箱子放不下了，背包還是只有 ${bot.inventory.emptySlotCount()} 格空的`);
    return stashed;
}

/** 身上每種物品幾個：Map(name → count)。 */
function itemTotals(bot) {
    const totals = new Map();
    for (const it of items(bot)) totals.set(it.name, (totals.get(it.name) || 0) + it.count);
    return totals;
}

/** 暫放到哪：有「暫存區」箱子放那裡，沒有放原木箱。 */
const stashPlace = (ctx) => ctx.places.stash || ctx.places.wood;
const stashLabel = (ctx) => (ctx.places.stash ? ctx.s.SUPPLY.stash : ctx.s.SUPPLY.wood);

/** 把暫放的拿回來。回傳拿回來的物品名稱（拿不回來的私訊主人）。 */
async function takeBackStash(ctx, stashed) {
    const back = [];
    for (const g of stashed) {
        if (!ctx.isActive()) break;
        const got = await takeFromBox(ctx, stashPlace(ctx), stashLabel(ctx), (it) => it.name === g.name, g.count, zhName(g.name));
        if (got > 0) back.push(g.name);
        if (got < g.count) ctx.alert(`⚠️ 暫放在「${stashLabel(ctx)}」箱子的 ${zhName(g.name)} 還有 ${g.count - got} 個沒拿回來（背包滿了？），請去拿一下`);
    }
    return back;
}

/** 多拿的儲物箱、告示牌、空界伏盒放回門口；有原木箱的話儲物箱、告示牌和補給時多出來的原木、木板、木棍放回原木箱。 */
async function returnSupplies(ctx) {
    for (const kind of ['chest', 'sign', 'shulker']) {
        if (!ctx.isActive()) return;
        const place = kind !== 'shulker' && ctx.places.wood ? ctx.places.wood : ctx.places[kind];
        const put = await putAllInto(ctx, place, (it) => supplyKind(it) === kind, `分類放回${SUPPLY_LABELS[kind]}`);
        if (put > 0) console.log(`📤 [分類] ${SUPPLY_LABELS[kind]}放回門口（${put} 疊）`);
    }
    if (ctx.places.wood && ctx.isActive()) await returnWood(ctx);
}

/** 補給時多出來的原木、木板、木棍放回原木箱（只放多出來的量，身上本來就有、要分類的不動）。 */
async function returnWood(ctx) {
    const { bot } = ctx;
    const left = Object.entries(ctx.woodExtra).map(([name, extra]) => [name, Math.min(extra, countOf(bot, name))]).filter(([, n]) => n > 0);
    if (left.length === 0) return;
    const before = Object.fromEntries(left.map(([name]) => [name, countOf(bot, name)]));
    await runChestTransaction(bot, bot.blockAt(ctx.places.wood), {
        label: '分類放回木頭',
        isCancelled: () => !ctx.isActive(),
        isDone: () => left.every(([name, n]) => countOf(bot, name) <= before[name] - n),
        work: async (chest) => {
            for (const [name, n] of left) await chest.deposit(bot.registry.itemsByName[name].id, null, n);
            return undefined;
        }
    });
    const put = left.map(([name, n]) => [name, Math.min(n, before[name] - countOf(bot, name))]).filter(([, n]) => n > 0);
    for (const [name, n] of put) ctx.woodExtra[name] -= n;
    if (put.length > 0) console.log(`📤 [分類] 多的放回「${ctx.s.SUPPLY.wood}」箱子：${put.map(([name, n]) => `${zhName(name)}×${n}`).join('、')}`);
}

// ── 物品的格子 ─────────────────────────────────────────────────────

/** 大箱子的另一半：base 往 ROW_DIR 一格。 */
const partnerOf = (s, base) => base.plus(map.dirVec(s.ROW_DIR));
/** 新格子放大箱子嗎（SORT.CHEST 'double'）；預設小箱子。 */
const useDouble = (s) => s.CHEST === 'double';

/**
 * 這格能不能用：箱子那疊（大箱子是兩半那兩疊，各 MAX_LAYERS 格高）是空氣、下面是實心；正面站的那格能站。null 代表區塊沒載入。
 * 旁邊本來有箱子沒關係：都是蹲著放（不會跟旁邊的合併）；大箱子右半邊蹲著點左半邊的側面放（只會跟左半邊合併）。
 */
function slotUsable(bot, s, base) {
    const front = map.frontOf(s, base);
    const bases = useDouble(s) ? [base, partnerOf(s, base)] : [base];
    const columns = [];
    for (let i = 0; i < s.MAX_LAYERS; i++) columns.push(...bases.map((b) => b.offset(0, i, 0)));
    const floors = [...bases.map((b) => b.offset(0, -1, 0)), front.offset(0, -1, 0)];
    if ([...columns, ...floors, front, front.offset(0, 1, 0)].some((pos) => !bot.blockAt(pos))) return null;
    return floors.every((pos) => isSolid(bot.blockAt(pos)))
        && !isSolid(bot.blockAt(front)) && isAir(bot.blockAt(front.offset(0, 1, 0)))
        && columns.every((pos) => isAir(bot.blockAt(pos)));
}

/** 這格為什麼不能用（給 sortcheck 回報）：哪一格是什麼方塊擋著、哪裡腳下不是實心。能用回傳 null。 */
function slotProblem(bot, s, base) {
    const front = map.frontOf(s, base);
    const bases = useDouble(s) ? [base, partnerOf(s, base)] : [base];
    const name = (pos) => { const b = bot.blockAt(pos); return b ? b.name : '沒載入'; };
    for (const b of bases) {
        for (let i = 0; i < s.MAX_LAYERS; i++) if (!isAir(bot.blockAt(b.offset(0, i, 0)))) return `箱子位置 ${posText(b.offset(0, i, 0))} 有 ${name(b.offset(0, i, 0))}`;
        if (!isSolid(bot.blockAt(b.offset(0, -1, 0)))) return `箱子下面 ${posText(b.offset(0, -1, 0))} 不是實心（${name(b.offset(0, -1, 0))}）`;
    }
    if (isSolid(bot.blockAt(front))) return `箱子前面站的地方 ${posText(front)} 有 ${name(front)}`;
    if (!isAir(bot.blockAt(front.offset(0, 1, 0)))) return `箱子前面頭的位置 ${posText(front.offset(0, 1, 0))} 有 ${name(front.offset(0, 1, 0))}`;
    if (!isSolid(bot.blockAt(front.offset(0, -1, 0)))) return `箱子前面腳下 ${posText(front.offset(0, -1, 0))} 不是實心（${name(front.offset(0, -1, 0))}）`;
    return null;
}

/** a、b 兩格合成一個大箱子了回傳 null；沒合成（單箱、不是箱子）回傳說明。 */
function doubleProblem(bot, a, b) {
    const blocks = [a, b].map((pos) => bot.blockAt(pos));
    for (const [i, block] of blocks.entries()) {
        if (!block || block.name !== 'chest') return `${posText([a, b][i])} 不是箱子（是 ${block ? block.name : '?'}）`;
    }
    const single = blocks.some((block) => typeof block.getProperties === 'function' && block.getProperties().type === 'single');
    return single ? `${posText(a)}、${posText(b)} 兩個箱子沒合成大箱子` : null;
}

/**
 * 在 a、a+ROW_DIR 放一個大箱子：a 蹲著點 ref 的 face 放（單箱，不會跟旁邊別的箱子合併），
 * 另一半蹲著點 a 的側面放（原版規則：蹲著點單箱側面放的箱子會跟它合成大箱子，朝向也跟它一樣）。
 * 回傳 null 代表成功，不然回傳原因。
 */
async function placeDoubleChest(ctx, a, ref, face) {
    const { bot, s } = ctx;
    const b = partnerOf(s, a);
    const take = () => items(bot).find((it) => it.name === 'chest');
    try {
        await placeItem(bot, take(), ref, face, { walk: (pos) => walkTo(ctx, pos) });
    } catch (err) {
        return `在 ${posText(a)} 放箱子失敗：${errorMessage(err)}`;
    }
    if (!bot.blockAt(a) || bot.blockAt(a).name !== 'chest') return `在 ${posText(a)} 放箱子失敗（放完那格是 ${bot.blockAt(a) ? bot.blockAt(a).name : '?'}）`;
    if (!take()) return `放完 ${posText(a)} 身上沒有第二個箱子了，請把它敲掉再試`;
    try {
        await placeItem(bot, take(), bot.blockAt(a), map.dirVec(s.ROW_DIR), { walk: (pos) => walkTo(ctx, pos) });
    } catch (err) {
        return `大箱子另一半 ${posText(b)} 放不上去：${errorMessage(err)}（${posText(a)} 那個單箱請敲掉再試）`;
    }
    return doubleProblem(bot, a, b);
}

/** 蹲著點 ref 的 face 放一個小箱子，確認放好、沒跟旁邊的合成大箱子。回傳 null 代表成功，不然回傳原因。 */
async function placeSingleChest(ctx, pos, ref, face) {
    const { bot } = ctx;
    try {
        await placeItem(bot, items(bot).find((it) => it.name === 'chest'), ref, face, { walk: (pos) => walkTo(ctx, pos) });
    } catch (err) {
        return `在 ${posText(pos)} 放箱子失敗：${errorMessage(err)}`;
    }
    const block = bot.blockAt(pos);
    if (!block || block.name !== 'chest') return `在 ${posText(pos)} 放箱子失敗（放完那格是 ${block ? block.name : '?'}）`;
    if (typeof block.getProperties === 'function' && block.getProperties().type !== 'single') {
        return `${posText(pos)} 的箱子跟旁邊的合成大箱子了（左右要隔開，SORT.SPACING 至少 2），請敲掉再試`;
    }
    return null;
}

/** 第一次存這種物品：找下一個空格子，放箱子、貼告示牌，記進清單。 */
async function createSlot(ctx, name) {
    const { bot, s } = ctx;
    for (;;) {
        if (!ctx.isActive()) return { stop: 'cancelled' };
        const index = map.nextFreeSlot(ctx.map, s);
        if (index < 0) return { stop: `倉儲格子用完了（${map.totalSlots(s)} 格），請在 config.js 的 SORT 加大 ROWS 或 PER_ROW` };
        const base = map.slotBase(s, index);
        const front = map.frontOf(s, base);
        await walkTo(ctx, front);
        const usable = slotUsable(bot, s, base);
        if (usable === null) return { stop: `第 ${index} 格 ${posText(base)} 的區塊沒載入（BOT 走不過去？）` };
        if (!usable) {
            console.log(`🚧 [分類] 第 ${index} 格 ${posText(base)} 有東西擋著（或腳下不是實心），跳過這格`);
            ctx.map.blocked.push(index);
            save(ctx);
            continue;
        }
        if (bot.entity.position.distanceTo(front.offset(0.5, 0, 0.5)) > 1.5) return { stop: `走不到第 ${index} 格箱子前面 ${posText(front)}` };

        const double = useDouble(s);
        const floor = bot.blockAt(base.offset(0, -1, 0));
        const placed = double ? await placeDoubleChest(ctx, base, floor, UP) : await placeSingleChest(ctx, base, floor, UP);
        const failed = placed && withDenial(ctx, placed);
        if (failed) {
            ctx.alert(`🚨 分類倉儲：${failed}`);
            return { stop: failed };
        }
        console.log(`📦 [分類] 新物品 ${zhName(name)}：第 ${index} 格 ${posText(base)} 放了${double ? '大箱子' : '箱子'}`);
        await placeSign(ctx, base, name);

        const entry = { slot: index, pos: [base.x, base.y, base.z], layers: 1, partial: false, double, zh: zhName(name) };
        ctx.map.items[name] = entry;
        save(ctx);
        return { entry };
    }
}

/**
 * 沒寫字的告示牌：伺服器放得太慢，BOT 以為沒放成功就放棄了，之後才冒出來的那種。
 * 不知道告示牌內容（還沒收到方塊資料）時不算，免得把有字的敲掉。
 */
function isBlankSign(block) {
    return Boolean(block && block.name.includes('sign') && block.entity && getSignText(block).trim() === '');
}

/**
 * 寫完字等伺服器把告示牌內容傳回來，確認真的有寫上 name。
 * @returns {Promise<boolean|null>} true 有字；false 等到時間還是沒有；null 不知道內容（沒收到方塊資料），當作有寫上
 */
async function waitSignText(bot, pos, name) {
    const deadline = Date.now() + SORT_TIMING.signVerifyMs;
    for (;;) {
        const block = bot.blockAt(pos);
        if (!block || !block.entity) return null;
        if (squash(getSignText(block)).includes(name)) return true;
        if (Date.now() >= deadline) return false;
        await sleep(100);
    }
}

/**
 * 箱子正面貼告示牌寫物品名稱。伺服器拒絕（剛瞬移過來，伺服器那邊位置還沒跟上）就等一下再貼一次；
 * 還是貼不上只記一筆（清單有座標就找得到，收尾 fixMissingSigns 會再補）。貼上了就把之前那筆拿掉。
 */
async function placeSign(ctx, base, name, { replace = false } = {}) {
    const { bot, s } = ctx;
    const mixed = Boolean(ctx.map && ctx.map.items[name] && ctx.map.items[name].mixed);
    const front = map.frontOf(s, base);
    const note = `${zhName(name)} 的箱子 ${posText(base)} 沒貼上告示牌`;
    let lastError = null;
    for (let attempt = 1; attempt <= SORT_TIMING.signTries && ctx.isActive(); attempt++) {
        try {
            if (attempt > 1) {
                await sleep(SORT_TIMING.signRetryWaitMs);
                await deps.syncInventory(bot);
            }
            let existing = bot.blockAt(front);
            if (replace && attempt === 1 && existing && existing.name.includes('sign') && !isBlankSign(existing)) {
                // 要改字（例如加註混裝）：舊告示牌敲掉重貼，直接改字伺服器不一定讓 BOT 改
                await deps.digBlock(bot, existing);
                existing = bot.blockAt(front);
            } else if (isBlankSign(existing)) {
                // 沒寫字的告示牌（之前放得太慢冒出來的）：敲掉重貼，直接寫字伺服器不一定讓 BOT 改
                console.log(`🪧 [分類] ${posText(front)} 的告示牌沒有字，敲掉重貼`);
                await deps.digBlock(bot, existing);
                existing = bot.blockAt(front);
            }
            // 上一次其實貼上了（伺服器回應慢）：直接寫字
            const already = existing && existing.name.includes('sign');
            if (!already) {
                const signItem = items(bot).find((it) => isSignItem(it.name));
                if (!signItem) throw new Error('身上沒有告示牌');
                await deps.placeItem(bot, signItem, bot.blockAt(base), map.dirVec(s.FACING), { walk: (pos) => walkTo(ctx, pos) });
                await sleep(SORT_TIMING.signEditWaitMs);
            }
            const sign = bot.blockAt(front);
            if (!sign || !sign.name.includes('sign')) throw new Error(`放完那格是 ${sign ? sign.name : '?'}`);
            const lines = [zhName(name).slice(0, 15), name.slice(0, 30), '自動分類'];
            if (lines[0] === lines[1]) lines.splice(1, 1);
            if (mixed) lines.push(MIXED_MARK);
            bot.updateSign(sign, lines.join('\n'));
            if (await waitSignText(bot, front, name) === false) throw new Error('寫完字讀回來還是空白');
            console.log(`🪧 [分類] 告示牌寫上：${lines.join(' / ')}${attempt > 1 ? `（第 ${attempt} 次才貼上）` : ''}`);
            ctx.notes = ctx.notes.filter((n) => n !== note); // 之前貼失敗、這次補上了：不要再報
            return true;
        } catch (err) {
            lastError = err;
            if (attempt < SORT_TIMING.signTries) console.log(`⚠️ [分類] ${posText(base)} 貼告示牌失敗：${errorMessage(err)}，等一下再貼一次`);
        }
    }
    if (!ctx.isActive()) return false;
    console.log(`⚠️ [分類] ${posText(base)} 貼告示牌失敗：${errorMessage(lastError)}（清單有記座標，不影響存放，收尾會再補）`);
    if (!ctx.notes.includes(note)) ctx.notes.push(note);
    return false;
}

function save(ctx) {
    try {
        map.saveMap(ctx.file, ctx.map);
    } catch (err) {
        console.log(`⚠️ [分類] 寫倉儲清單失敗：${errorMessage(err)}`);
    }
}

const chestsPerLayer = (entry) => (entry.double ? 2 : 1);
const layerPos = (entry, layer) => new Vec3(entry.pos[0], entry.pos[1] + layer, entry.pos[2]);

/**
 * 看每一層箱子：還有幾個空格、有沒有只裝 name 還沒滿的界伏盒。
 * @returns {Promise<{layers?: Array<{empty: number, partialSlot: number|null}>, skip?: string}>}
 */
async function scanLayers(ctx, entry, name) {
    const { bot } = ctx;
    const result = [];
    for (let layer = 0; layer < entry.layers; layer++) {
        const block = bot.blockAt(layerPos(entry, layer));
        if (!block || block.name !== 'chest') return { skip: `${zhName(name)} 第 ${layer + 1} 層箱子 ${posText(layerPos(entry, layer))} 不見了（現在是 ${block ? block.name : '?'}）` };
        if (entry.double) {
            const broken = doubleProblem(bot, layerPos(entry, layer), partnerOf(ctx.s, layerPos(entry, layer)));
            if (broken) return { skip: `${zhName(name)} 第 ${layer + 1} 層大箱子壞了：${broken}` };
        }
        let chest = await openChestNearby(bot, block, () => !ctx.isActive(), { navigate: false });
        if (!chest && ctx.isActive()) {
            // 剛瞬移到箱子前，伺服器那邊的位置可能還沒跟上就點了：等一下、重新走到箱子旁邊再開一次
            await sleep(SORT_TIMING.reopenWaitMs);
            chest = await openChestNearby(bot, block, () => !ctx.isActive(), { navigate: true });
        }
        if (!chest) return { skip: `${zhName(name)} 的箱子 ${posText(block.position)} 打不開` };
        try {
            const slots = chest.slots.slice(0, chest.inventoryStart);
            const partial = slots.findIndex((it) => it && holdsOnly(it, name) && shulkerRoom(shulkerContents(it), name, stackSize(bot, name)) > 0);
            result.push({
                size: slots.length,
                empty: slots.filter((it) => !it).length,
                loose: slots.filter((it) => it && it.name === name).length,       // 散裝幾疊
                shulkers: slots.filter((it) => it && isShulker(it.name)).length,  // 界伏盒幾個
                partialSlot: partial >= 0 ? partial : null
            });
        } finally {
            chest.close();
        }
        await sleep(SORT_TIMING.clickPauseMs);
    }
    return { layers: result };
}

/** 從第 layer 層箱子拿出裝到一半的界伏盒。 */
async function withdrawPartial(ctx, entry, layer, name) {
    const { bot } = ctx;
    const before = shulkersWith(bot, name);
    const result = await runChestTransaction(bot, bot.blockAt(layerPos(entry, layer)), {
        label: '分類拿界伏盒',
        navigate: false,
        isCancelled: () => !ctx.isActive(),
        isDone: () => shulkersWith(bot, name) > before,
        work: async (chest) => {
            const slot = chest.slots.slice(0, chest.inventoryStart).findIndex((it) => it && holdsOnly(it, name) && shulkerRoom(shulkerContents(it), name, stackSize(bot, name)) > 0);
            if (slot < 0) return '箱子裡的界伏盒不見了';
            await shiftClick(bot, slot);
            return undefined;
        }
    });
    return result.ok;
}

/** 界伏盒放在哪：箱子正面那格的左右、再前面一格，要空氣、上面空氣（打開要空間）、下面實心。 */
function shulkerSpot(bot, s, base) {
    const front = map.frontOf(s, base);
    const row = map.dirVec(s.ROW_DIR);
    for (const pos of [front.plus(row), front.minus(row), front.plus(map.dirVec(s.FACING))]) {
        if (bot.entity && overlapsBot(bot, pos)) continue;
        if (isAir(bot.blockAt(pos)) && isAir(bot.blockAt(pos.offset(0, 1, 0))) && isFloor(bot.blockAt(pos.offset(0, -1, 0)))) return pos;
    }
    return null;
}

/** 界伏盒放地上 → 打開把 name 放進去 → 敲回來撿起來。回傳 { skip } / { stop } / {}。 */
async function fillShulker(ctx, entry, name, shulkerItem) {
    const { bot, s } = ctx;
    const base = layerPos(entry, 0);
    const spot = shulkerSpot(bot, s, base);
    if (!spot) return { skip: `${zhName(name)} 的箱子 ${posText(base)} 旁邊沒有空位放界伏盒（正面左右要空出來）` };
    const placeError = await placeShulker(ctx, shulkerItem, spot);
    if (placeError) return { skip: placeError };
    const placed = bot.blockAt(spot);

    let moved = 0;
    try {
        const box = await withTimeout(bot.openContainer(placed), SORT_TIMING.openTimeoutMs, '界伏盒打不開');
        await sleep(SORT_TIMING.afterOpenMs);
        try {
            const size = stackSize(bot, name);
            const inBox = box.slots.slice(0, SHULKER_SLOTS);
            let room = inBox.reduce((sum, it) => sum + (!it ? size : it.name === name ? size - it.count : 0), 0);
            for (const slot of windowInventorySlots(box, (it) => it.name === name)) {
                if (room <= 0 || !ctx.isActive()) break;
                const count = box.slots[slot].count;
                await shiftClick(bot, slot);
                moved += Math.min(count, room);
                room -= count;
            }
        } finally {
            box.close();
        }
    } catch (err) {
        console.log(`⚠️ [分類] 開界伏盒裝東西失敗：${errorMessage(err)}`);
    }
    await sleep(SORT_TIMING.clickPauseMs);

    // 敲回來（不管有沒有裝成功，都不能留在地上）
    const failed = await breakAndCollectShulker(ctx, spot);
    if (failed) {
        ctx.alert(`⚠️ 界伏盒（裝著 ${zhName(name)}）${failed}，請去看一下`);
        return { stop: `界伏盒${failed}` };
    }
    if (moved > 0) console.log(`📥 [分類] ${zhName(name)} 裝進界伏盒 ${moved} 個`);
    return { moved };
}

/**
 * 界伏盒放到 spot（下面那格的上面）。先記進倉儲清單：放下去之後出了什麼事沒敲回來，下次也找得回來。
 * 伺服器沒回應（LAG）不代表沒放：等一下再看那格，真的有界伏盒就照常繼續。回傳 null 代表放好了，不然回傳原因。
 */
async function placeShulker(ctx, item, spot) {
    const { bot } = ctx;
    rememberShulker(ctx, spot);
    const before = shulkerTotal(bot);
    let error = null;
    try {
        await deps.placeItem(bot, item, bot.blockAt(spot.offset(0, -1, 0)), UP, { walk: (pos) => walkTo(ctx, pos) });
    } catch (err) {
        error = errorMessage(err);
        await sleep(deps.lagCheckMs);
    }
    let placed = bot.blockAt(spot);
    if (error && !(placed && isShulker(placed.name))) {
        // LAG 時「這格放了界伏盒」的方塊更新可能一直沒送到，BOT 的地圖還以為是空氣（之後會直接走進去、卡住）。
        // 以背包為準：向伺服器要一次背包內容，界伏盒少了一個就是真的放下了，把地圖上那格補成界伏盒
        await deps.syncInventory(bot);
        const info = bot.registry.blocksByName[item.name];
        if (shulkerTotal(bot) < before && info && bot.world && typeof bot.world.setBlockStateId === 'function') {
            bot.world.setBlockStateId(spot, info.defaultState);
            placed = bot.blockAt(spot);
            console.log(`⚠️ [分類] 放界伏盒時伺服器沒回應，但背包的界伏盒少了一個：${posText(spot)} 其實放下了（地圖沒更新，自己補上）`);
        }
    }
    if (placed && isShulker(placed.name)) {
        if (error) console.log(`⚠️ [分類] 放界伏盒時伺服器沒回應（${error}），但 ${posText(spot)} 其實放下了，繼續`);
        return null;
    }
    if (placed && !isAir(placed)) {
        // 伺服器那邊手上其實是別的東西（例如告示牌），放成了別的方塊：敲掉撿回來
        console.log(`⚠️ [分類] 要放界伏盒，${posText(spot)} 卻放成了 ${placed.name}（伺服器那邊手上拿錯東西），敲掉`);
        try {
            await withTimeout(bot.dig(placed, true), SORT_TIMING.digTimeoutMs, '敲掉逾時');
        } catch (err) {
            ctx.notes.push(`${posText(spot)} 誤放了 ${placed.name}，敲不掉：${errorMessage(err)}`);
        }
        await deps.syncInventory(bot);
        forgetShulker(ctx, spot);
        return `放界伏盒時手上拿錯東西（放成 ${placed.name}，已敲掉）`;
    }
    forgetShulker(ctx, spot);
    return withDenial(ctx, `放界伏盒失敗：${error || `那格是 ${placed ? placed.name : '?'}`}`);
}

/** 放在地上的界伏盒記在倉儲清單的 placedShulkers，敲回來才拿掉。 */
function rememberShulker(ctx, pos) {
    const list = ctx.map.placedShulkers || (ctx.map.placedShulkers = []);
    if (!list.some((p) => p[0] === pos.x && p[1] === pos.y && p[2] === pos.z)) list.push([pos.x, pos.y, pos.z]);
    save(ctx);
}

function forgetShulker(ctx, pos) {
    const list = ctx.map.placedShulkers || [];
    const left = list.filter((p) => !(p[0] === pos.x && p[1] === pos.y && p[2] === pos.z));
    if (left.length === list.length) return;
    ctx.map.placedShulkers = left;
    save(ctx);
}

/**
 * 之前放在地上沒敲回來的界伏盒（伺服器 LAG、斷線、停下來）找回來：還在就走過去敲掉撿起來，不在了就從清單拿掉。
 * 不撿的話會擋在 1 格寬的走道上，BOT 走路不挖方塊，繞不過去。
 */
async function recoverPlacedShulkers(ctx) {
    const { bot } = ctx;
    // 清單以外：每個箱子前面放界伏盒的那幾格（正面的左右、再前面）也看一下（舊版留下的沒記到清單）
    for (const entry of Object.values(ctx.map.items)) {
        const front = map.frontOf(ctx.s, new Vec3(...entry.pos));
        const row = map.dirVec(ctx.s.ROW_DIR);
        for (const pos of [front.plus(row), front.minus(row), front.plus(map.dirVec(ctx.s.FACING))]) {
            const block = bot.blockAt(pos);
            if (block && isShulker(block.name)) rememberShulker(ctx, pos);
        }
    }
    for (const [x, y, z] of [...(ctx.map.placedShulkers || [])]) {
        if (!ctx.isActive()) return;
        const pos = new Vec3(x, y, z);
        const block = bot.blockAt(pos);
        if (!block) continue; // 區塊沒載入，下次再看
        if (!isShulker(block.name)) {
            forgetShulker(ctx, pos);
            continue;
        }
        console.log(`🧹 [分類] ${posText(pos)} 有之前沒敲回來的界伏盒，去撿回來`);
        const start = snapshot(bot);
        try {
            const failed = await breakAndCollectShulker(ctx, pos);
            ledger(ctx, `地上 ${posText(pos)}（之前留下的界伏盒）`, start);
            if (failed) ctx.notes.push(`之前留下的界伏盒${failed}`);
        } catch (err) {
            ctx.notes.push(`${posText(pos)} 有之前留下的界伏盒，撿不回來：${errorMessage(err)}`);
        } finally {
            haltBot(bot);
        }
    }
}

/** 地上掉落的界伏盒（離 near 10 格內），近的先。讀不到掉落物資料的（剛生成）只算 3 格內的。 */
function shulkerDrops(bot, near) {
    const center = near.offset(0.5, 0.5, 0.5);
    return Object.values(bot.entities)
        .filter((e) => {
            if (e.name !== 'item' || !e.position) return false;
            const distance = e.position.distanceTo(center);
            let dropped = null;
            try {
                dropped = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : null;
            } catch (err) {
                dropped = null;
            }
            return dropped ? isShulker(dropped.name) && distance < 10 : distance < 3;
        })
        .sort((a, b) => a.position.distanceTo(center) - b.position.distanceTo(center));
}

/**
 * 等撿回界伏盒（身上界伏盒數量回到 total）：沒撿到就走到界伏盒掉落物那裡（只追界伏盒，不撿別的），
 * 最多追 pickupTotalMs；背包滿了先騰一格。
 * @param {Vec3} [near] 界伏盒原本在的位置（找掉落物的中心），沒給就用 BOT 的位置
 */
async function pickUp(ctx, total, near = null) {
    const { bot } = ctx;
    const back = () => shulkerTotal(bot) >= total;
    const deadline = Date.now() + SORT_TIMING.pickupTotalMs;
    let missing = 0;
    while (ctx.isActive() && Date.now() < deadline) {
        if (await waitForCondition(back, Math.min(SORT_TIMING.pickupWaitMs, Math.max(0, deadline - Date.now())), () => !ctx.isActive())) return true;
        const drop = shulkerDrops(bot, near || bot.entity.position.floored())[0];
        if (!drop) {
            if (++missing >= 2) break; // 看不到掉落物（被別人撿走、掉進岩漿…）
            continue;
        }
        if (bot.inventory.emptySlotCount() === 0) await ensureRoom(ctx, 1);
        await walkTo(ctx, drop.position.floored());
    }
    return back();
}

/**
 * 背包至少留 n 格空的（撿界伏盒用）：不夠就挑疊數最少的散裝物品整種暫放進「暫存區」（沒有就原木箱），
 * 存完身上的東西會再拿回來分類（drainStash）。沒東西可以暫放就照樣繼續。
 */
async function ensureRoom(ctx, n) {
    const { bot } = ctx;
    const need = n - bot.inventory.emptySlotCount();
    const target = stashPlace(ctx);
    if (need <= 0 || !target) return;
    const picked = pickStash(items(bot).filter(isSortable), need, woodNames(ctx.s));
    if (picked.length === 0) {
        console.log(`⚠️ [分類] 背包沒有空格撿界伏盒，也沒有散裝的東西可以暫放`);
        return;
    }
    const names = new Set(picked.map((g) => g.name));
    const put = await putAllInto(ctx, target, (it) => names.has(it.name), '撿界伏盒前暫放');
    if (put > 0) {
        ctx.stashEmpty = false;
        console.log(`📦 [分類] 背包滿了，先把 ${[...names].map(zhName).join('、')} 暫放進「${stashLabel(ctx)}」箱子，騰出空格撿界伏盒（之後會拿回來分類）`);
    }
}

/**
 * 敲掉 spot 的界伏盒並確實撿回來：先騰出背包空格；那格讀不到（區塊沒載入）或太遠就先走過去等它載入；
 * 敲完只追界伏盒掉落物。成功回傳 null，不然回傳原因（例如「敲下來了但沒撿回來」）。
 */
async function breakAndCollectShulker(ctx, spot) {
    const { bot } = ctx;
    await ensureRoom(ctx, 1);
    if (!ctx.isActive()) return '已停止';
    if (!bot.blockAt(spot) || bot.entity.position.distanceTo(spot.offset(0.5, 0.5, 0.5)) > 4.5) {
        try {
            // 不挖不墊：預設設定會挖開擋路的方塊（偶爾挖掉主人鋪的黑色羊毛地板）
            await withSafeMovements(bot, () => withTimeout(bot.pathfinder.goto(new goals.GoalNear(spot.x, spot.y, spot.z, 2)), SORT_TIMING.walkTimeoutMs, '走路逾時'));
        } catch (err) {
            console.log(`⚠️ [分類] 走到界伏盒 ${posText(spot)} 旁邊失敗：${errorMessage(err)}`);
        } finally {
            haltBot(bot);
        }
        await waitForCondition(() => Boolean(bot.blockAt(spot)), 3000, () => !ctx.isActive(), 200);
    }
    const block = bot.blockAt(spot);
    if (!block) return `放在 ${posText(spot)} 讀不到（區塊沒載入），敲不回來`;
    if (!isShulker(block.name)) {
        forgetShulker(ctx, spot);
        return null; // 已經不在了（敲過、被撿走）
    }
    const total = shulkerTotal(bot) + 1;
    const floorPos = spot.offset(0, -1, 0);
    const floorBefore = bot.blockAt(floorPos);
    const pickaxe = items(bot).filter((it) => it.name.includes('pickaxe')).sort((a, b) => durabilityLeft(bot, b) - durabilityLeft(bot, a))[0];
    try {
        if (pickaxe) await equipToHand(bot, pickaxe);
        await withTimeout(bot.dig(block, true), SORT_TIMING.digTimeoutMs, '敲界伏盒逾時');
    } catch (err) {
        return `放在 ${posText(spot)} 敲不回來：${errorMessage(err)}`;
    }
    forgetShulker(ctx, spot);
    const picked = await pickUp(ctx, total, spot);
    checkFloor(ctx, floorPos, floorBefore);
    if (!picked) return `敲下來了但沒撿回來（掉在 ${posText(spot)} 附近）`;
    await syncInventory(bot);
    return null;
}

/** 敲完界伏盒，下面那格地板不見了（本來有方塊、現在是空氣）就印出來並記進這趟的報告（主人要手動補）。 */
function checkFloor(ctx, floorPos, before) {
    const after = ctx.bot.blockAt(floorPos);
    if (!before || isAir(before) || !after || !isAir(after)) return;
    const text = `${posText(floorPos)} 的地板 ${zhName(before.name)} 不見了（敲界伏盒時），要補`;
    console.log(`⚠️ [分類] ${text}`);
    if (ctx.notes) ctx.notes.push(text);
}

/** 身上只裝 name 的界伏盒放回 name 的箱子（有空格的那層）。放回去回傳 true。 */
async function returnPackedBox(ctx, entry, name) {
    if (!(await walkTo(ctx, map.frontOf(ctx.s, layerPos(entry, 0))))) return false;
    const scan = await scanLayers(ctx, entry, name);
    if (scan.skip) return false;
    const layer = scan.layers.findIndex((l) => l.empty > 0);
    if (layer < 0) return false;
    const done = (await depositShulker(ctx, entry, layer, name)) === true;
    if (done) console.log(`📦 [分類] ${zhName(name)} 的界伏盒放回第 ${layer + 1} 層（沒丟進佇列區）`);
    return done;
}

/** 收尾：身上只裝一種東西的界伏盒，那種東西有箱子的就放回去（佇列區只收真的分不了的）。 */
async function returnPackedBoxes(ctx) {
    const { bot } = ctx;
    const names = [...new Set(items(bot).map(packedName).filter(Boolean))];
    for (const name of names) {
        const entry = ctx.map.items[name];
        if (!entry) continue;
        for (let i = 0; i < SORT_TIMING.workSlots && shulkersWith(bot, name) > 0 && ctx.isActive(); i++) {
            if (!(await returnPackedBox(ctx, entry, name))) break;
        }
    }
}

/** 把身上裝了 name 的界伏盒放進第 layer 層箱子。 */
async function depositShulker(ctx, entry, layer, name) {
    const { bot } = ctx;
    const before = shulkersWith(bot, name);
    const result = await runChestTransaction(bot, bot.blockAt(layerPos(entry, layer)), {
        label: '分類放界伏盒',
        navigate: false,
        isCancelled: () => !ctx.isActive(),
        isDone: () => shulkersWith(bot, name) < before,
        work: async (chest) => {
            const [slot] = windowInventorySlots(chest, (it) => holdsOnly(it, name));
            if (slot === undefined) return '身上找不到裝好的界伏盒';
            await shiftClick(bot, slot);
            return undefined;
        }
    });
    return result.ok ? true : result.reason === 'open_failed' ? '箱子打不開' : result.reason === 'unverified' ? '點了伺服器沒反應' : result.reason;
}

/** 往上疊一個箱子（第 entry.layers 層）。 */
async function addLayer(ctx, entry, name) {
    const { bot, s } = ctx;
    const pos = layerPos(entry, entry.layers);
    const below = bot.blockAt(layerPos(entry, entry.layers - 1));
    if (entry.double) {
        const failed = await placeDoubleChest(ctx, pos, below, UP);
        if (failed) {
            ctx.alert(`🚨 分類倉儲疊箱子：${failed}`);
            return failed;
        }
    } else {
        // 小箱子格子：疊小箱子
        const failed = await placeSingleChest(ctx, pos, below, UP);
        if (failed) return withDenial(ctx, `疊箱子失敗：${failed}`);
    }
    entry.layers += 1;
    save(ctx);
    console.log(`📦 [分類] ${zhName(name)} 的箱子滿了，往上疊第 ${entry.layers} 層`);
    if (entry.layers >= s.MAX_LAYERS) ctx.alert(`📦 ${zhName(name)} 的箱子已經疊到第 ${entry.layers} 層（${posText(layerPos(entry, 0))}），快滿了，該清理物資了`);
    return null;
}

/** 箱子格數的一半（小箱子 27 格 → 13）。 */
const halfOf = (layer) => Math.floor(layer.size / 2);

/**
 * 盒裝混搭散裝：這一步要做什麼。
 * @param {Array<{size: number, empty: number, shulkers: number, loose?: number}>} layers 每一層的狀況（最下層在前）
 * @param {number} maxLayers
 * @param {boolean} holdingBoxes 身上有裝好（或裝一半）的界伏盒
 * @returns {'deposit-box'|'make-room'|'full'|'add-layer'|'loose'|'pack'}
 */
function planStep(layers, maxLayers, holdingBoxes) {
    const top = layers[layers.length - 1];
    const half = halfOf(top);
    if (holdingBoxes) {
        // 下面幾層放滿界伏盒才往上：最下面「還有空格或還有散裝」的那層，有空格就放；
        // 沒空格（剩下的是散裝）就先把散裝拿出來騰位置（12/30 實測：第 1 層一半散裝一半盒子就往上疊，
        // 之後的盒子都放第 2 層，第 1 層那一半散裝永遠佔著）
        const target = layers.findIndex((l) => l.empty > 0 || l.loose > 0);
        if (target >= 0) return layers[target].empty > 0 ? 'deposit-box' : 'make-room';
        return layers.length >= maxLayers ? 'full' : 'add-layer';
    }
    if (top.shulkers > half && layers.length < maxLayers) return 'add-layer';
    if (top.empty > half) return 'loose';
    return 'pack';
}

/**
 * 存一步（呼叫端一輪一輪叫到身上沒有這種物品）。盒裝混搭散裝，看最上層那個箱子：
 *   身上有裝好（或裝一半）的界伏盒 → 放進最下面還有空格的那層；更下面的層還有散裝，就先拿幾疊散裝出來騰位置
 *   最上層的界伏盒超過一半 → 往上多疊一層，新的那層放散裝（疊到 MAX_LAYERS 就不疊了）
 *   最上層空格超過一半 → 散裝直接放，放到空格剩一半
 *   空格剩一半以下 → 身上剩下的散裝裝進界伏盒（下一步再放回去）；箱子裡已經放的散裝不動
 * @returns {Promise<{ok?: true, need?: 'shulker'|'chest', skip?: string, stop?: string}>}
 */
async function storeOneBox(ctx, entry, name) {
    const { bot, s } = ctx;
    const base = layerPos(entry, 0);
    // 撿界伏盒時可能走去追掉落物：每一步都先走回箱子前面（不然箱子打不開）
    if (!(await walkTo(ctx, map.frontOf(s, base)))) return { skip: `走不到 ${zhName(name)} 的箱子 ${posText(base)} 前面` };
    const scan = await scanLayers(ctx, entry, name);
    if (scan.skip) return { skip: scan.skip };
    const topIndex = entry.layers - 1;
    const top = scan.layers[topIndex];
    const holdingBoxes = shulkersWith(bot, name) > 0;
    if (!holdingBoxes && countOf(bot, name) === 0) return { ok: true };
    let step = planStep(scan.layers, s.MAX_LAYERS, holdingBoxes);

    if (step === 'make-room') {
        // 這層沒空格但有散裝：背包放得下就把這層的散裝都拿出來（背包留 1 格），下一步把盒子放進去；
        // 拿出來的散裝之後照規則放上層或裝盒。一次拿完，不要每放一盒換一疊、來回開好幾十次箱子
        const layer = scan.layers.findIndex((l) => l.empty > 0 || l.loose > 0);
        let want = scan.layers[layer].loose;
        const before = countOf(bot, name);
        await takeLooseFrom(ctx, entry, layer, name, () => want--, 1);
        const taken = countOf(bot, name) - before;
        if (taken > 0) {
            console.log(`📤 [分類] ${zhName(name)} 第 ${layer + 1} 層拿出散裝 ${taken} 個，空出位置放界伏盒（下面的層放滿界伏盒才往上放）`);
            return { ok: true };
        }
        // 背包滿了拿不出來：照舊放在上面有空格的層，或往上疊
        step = scan.layers.some((l) => l.empty > 0) ? 'deposit-box' : (scan.layers.length >= s.MAX_LAYERS ? 'full' : 'add-layer');
    }

    if (step === 'full') {
        ctx.alert(`🚨 ${zhName(name)} 的箱子 ${s.MAX_LAYERS} 層都滿了（${posText(base)}），該清理物資了！剩下的先留在身上`);
        return { skip: `${zhName(name)} 的箱子 ${s.MAX_LAYERS} 層都滿了` };
    }
    if (step === 'add-layer') {
        // 身上的界伏盒沒地方放，或最上層一半以上是界伏盒：往上多疊一層（新的那層放散裝）
        if (countKind(bot, 'chest') < chestsPerLayer(entry)) return { need: 'chest' };
        const failed = await addLayer(ctx, entry, name);
        if (failed) return { skip: failed };
        if (!holdingBoxes) console.log(`📦 [分類] ${zhName(name)} 第 ${topIndex + 1} 層一半以上是界伏盒，往上疊一層放散裝`);
        return { ok: true };
    }
    // 身上裝好的界伏盒：放進最下面還有空格的那層
    if (step === 'deposit-box') {
        const layer = scan.layers.findIndex((l) => l.empty > 0);
        const box = items(bot).find((it) => holdsOnly(it, name));
        const partial = box ? shulkerRoom(shulkerContents(box), name, stackSize(bot, name)) > 0 : false;
        const deposited = await depositShulker(ctx, entry, layer, name);
        if (deposited !== true) return { skip: `${zhName(name)} 的界伏盒放不進箱子（${deposited}）` };
        entry.partial = partial;
        save(ctx);
        return { ok: true };
    }

    // 最上層空格超過一半：散裝直接放（放到空格剩一半）
    if (step === 'loose') {
        const moved = await depositLoose(ctx, entry, topIndex, name, halfOf(top));
        if (moved > 0) {
            console.log(`📥 [分類] ${zhName(name)} 散裝放進第 ${topIndex + 1} 層 ${moved} 個`);
            return { ok: true };
        }
    }

    // 空格剩一半以下：身上剩下的散裝裝進界伏盒（先拿裝到一半的，沒有用空的）；箱子裡已經放的散裝不動
    let box = heldPartial(bot, name);
    const partialLayer = scan.layers.findIndex((l) => l.partialSlot !== null);
    if (!box && partialLayer >= 0 && bot.inventory.emptySlotCount() > 0 && await withdrawPartial(ctx, entry, partialLayer, name)) {
        box = heldPartial(bot, name);
        console.log(`📤 [分類] 從第 ${partialLayer + 1} 層拿出裝到一半的界伏盒`);
    }
    if (!box) box = items(bot).find(isEmptyShulker);
    if (!box) return { need: 'shulker' };
    const filled = await fillShulker(ctx, entry, name, box);
    if (filled.skip || filled.stop) {
        // 裝盒失敗：從箱子拿出來的（或身上裝好的）界伏盒放回這種物品的箱子，不要被當成雜物丟進佇列區
        if (shulkersWith(bot, name) > 0 && ctx.isActive()) await returnPackedBox(ctx, entry, name);
        return filled;
    }
    return { ok: true }; // 下一步把裝好的界伏盒放回去
}

/** 身上的散裝 name 放進第 layer 層箱子，箱子空格剩 keepFree 格就停。回傳放了幾個。 */
async function depositLoose(ctx, entry, layer, name, keepFree) {
    const { bot } = ctx;
    const before = countOf(bot, name);
    await runChestTransaction(bot, bot.blockAt(layerPos(entry, layer)), {
        label: '分類放散裝',
        navigate: false,
        isCancelled: () => !ctx.isActive(),
        isDone: () => true,
        work: async (chest) => {
            for (const slot of windowInventorySlots(chest, (it) => it.name === name)) {
                if (chestFree(chest) <= keepFree || !ctx.isActive()) break;
                await shiftClick(bot, slot);
            }
            return undefined;
        }
    });
    await syncInventory(bot);
    return Math.max(0, before - countOf(bot, name));
}

/** 箱子（視窗上半部）還有幾格空的。 */
const chestFree = (window) => window.slots.slice(0, window.inventoryStart).filter((it) => !it).length;

/** 一種物品全部存完（或存不下）。 */
async function sortOne(ctx, name) {
    const startCount = countOf(ctx.bot, name) + ctx.heldBack(name); // 帶來的裝好的界伏盒也算
    try {
        return await sortOneRounds(ctx, name);
    } finally {
        const stored = startCount - countOf(ctx.bot, name) - ctx.heldBack(name);
        if (stored > 0) {
            ctx.stored.push(`${zhName(name)}×${stored}`);
            const entry = ctx.map.items[name];
            if (ctx.ledger) ctx.ledger.push(`📥 存進${zhName(name)}的箱子${entry ? ` ${posText(layerPos(entry, 0))}` : ''}：${zhName(name)}×${stored}`);
        }
    }
}

async function sortOneRounds(ctx, name) {
    const { bot } = ctx;
    for (let round = 0; round < SORT_TIMING.maxRoundsPerItem; round++) {
        if (!ctx.isActive()) return { stop: 'cancelled' };
        if (countOf(bot, name) === 0 && shulkersWith(bot, name) === 0) break;
        let entry = ctx.map.items[name];
        if (!entry) {
            const lack = await ensureSupply(ctx, { chest: useDouble(ctx.s) ? 2 : 1, sign: 1 });
            if (lack) return lack;
            const created = await createSlot(ctx, name);
            if (created.stop) return created;
            entry = created.entry;
        }
        const step = await storeOneBox(ctx, entry, name);
        if (step.ok) continue;
        if (step.need === 'shulker') {
            const boxes = Math.min(SORT_TIMING.maxShulkersPerTrip, Math.ceil(countOf(bot, name) / (SHULKER_SLOTS * stackSize(bot, name))));
            const lack = await ensureSupply(ctx, { shulker: Math.max(1, boxes) });
            if (lack) return lack;
            continue;
        }
        if (step.need === 'chest') {
            const lack = await ensureSupply(ctx, { chest: chestsPerLayer(entry) });
            if (lack) return lack;
            continue;
        }
        return step;
    }
    return {};
}

// ── 鎬子 ───────────────────────────────────────────────────────────

/** 鎬子還剩多少耐久（沒有耐久資料的當作全新）。 */
function durabilityLeft(bot, item) {
    const info = bot.registry.items[item.type];
    const max = info && info.maxDurability;
    return max ? max - (item.durabilityUsed || 0) : Infinity;
}

const goodPickaxe = (bot) => items(bot).some((it) => it.name.includes('pickaxe') && durabilityLeft(bot, it) >= SORT_TIMING.pickaxeMinDurability);

/**
 * 敲界伏盒要鎬子：身上沒有（或快壞了）就先回基地從裝備區拿一把。
 * @returns {Promise<string|null>} 拿不到的原因
 */
async function ensurePickaxe(bot, isActive) {
    if (goodPickaxe(bot)) return null;
    if (bot.inventory.emptySlotCount() === 0) return '身上沒有鎬子（敲界伏盒要用），背包也沒空格去拿';
    console.log(`⛏️ [分類] 身上沒有鎬子（或快壞了），先回基地裝備區拿：${config.WARP_BASE_COMMAND}`);
    bot.chat(config.WARP_BASE_COMMAND);
    await sleep(config.TELEPORT_WAIT_MS);
    if (!isActive()) return 'cancelled';
    const { chest, reason } = findSignChest(bot, config.SUPPLY_SIGN_KEYWORD);
    if (!chest) return `沒有鎬子，裝備區也找不到：${reason}`;
    const result = await runChestTransaction(bot, chest, {
        label: '分類拿鎬子',
        isCancelled: () => !isActive(),
        isDone: () => goodPickaxe(bot),
        work: async (window) => {
            const pick = window.slots.slice(0, window.inventoryStart).find((it) => it && it.name.includes('pickaxe') && durabilityLeft(bot, it) >= SORT_TIMING.pickaxeMinDurability);
            if (!pick) return '裝備區沒有鎬子';
            await window.withdraw(pick.type, null, 1);
            return undefined;
        }
    });
    if (goodPickaxe(bot)) {
        console.log('⛏️ [分類] 拿到鎬子了');
        return null;
    }
    return `沒有鎬子（敲界伏盒要用）：${result.reason === 'cancelled' ? 'cancelled' : result.reason}`;
}

// ── 從倉庫拿東西（任務用）──────────────────────────────────────────

/** 第 layer 層箱子裡的散裝 name 拿出來（Shift 點），拿到 left() 不用再拿、或背包只剩 keepFree 格就停。 */
async function takeLooseFrom(ctx, entry, layer, name, left, keepFree) {
    const { bot } = ctx;
    await deps.chestTransaction(bot, bot.blockAt(layerPos(entry, layer)), {
        label: '倉庫拿散裝',
        navigate: false,
        isCancelled: () => !ctx.isActive(),
        isDone: () => true,
        work: async (chest) => {
            const slots = chest.slots.slice(0, chest.inventoryStart).map((it, slot) => (it && it.name === name ? slot : -1)).filter((slot) => slot >= 0);
            for (const slot of slots) {
                if (left() <= 0 || windowFree(chest) <= keepFree || !ctx.isActive()) break;
                await deps.shiftClick(bot, slot);
            }
            return undefined;
        }
    });
    await deps.syncInventory(bot);
}

/**
 * 第 layer 層箱子裡拿一個只裝 name 的界伏盒出來，放地上打開拿到夠、敲回來，還有剩就放回同一層（拿空的當補給，收尾放回門口）。
 * @returns {Promise<boolean>} 這次有從界伏盒拿到東西，可以再拿下一盒（箱子裡沒有了、背包放不下、打開了卻沒拿到都回傳 false）
 */
async function takeFromBoxInLayer(ctx, entry, layer, name, left, keepFree) {
    const { bot, s } = ctx;
    let took = false;
    await deps.chestTransaction(bot, bot.blockAt(layerPos(entry, layer)), {
        label: '倉庫拿界伏盒',
        navigate: false,
        isCancelled: () => !ctx.isActive(),
        isDone: () => true,
        work: async (chest) => {
            const slot = chest.slots.slice(0, chest.inventoryStart).findIndex((it) => it && holdsOnly(it, name));
            // 打開界伏盒後要剩超過 keepFree + 1 格才拿得了東西（留一格撿界伏盒）：這裡用同一個門檻，
            // 不然剛好差一格時會拿出來、放地上、什麼都沒拿、敲回去，一層空轉 27 次
            if (slot < 0 || windowFree(chest) <= keepFree + 1) return undefined;
            await deps.shiftClick(bot, slot);
            took = true;
            return undefined;
        }
    });
    await deps.syncInventory(bot);
    const box = items(bot).find((it) => holdsOnly(it, name));
    if (!took || !box) return false;
    const before = countOf(bot, name);

    const tried = [];
    let spot = null;
    for (let attempt = 0; attempt < 3 && ctx.isActive(); attempt++) {
        const candidate = openSpot(bot, tried);
        if (!candidate) break;
        const failed = await deps.placeShulker(ctx, box, candidate);
        if (!failed) {
            spot = candidate;
            break;
        }
        tried.push(candidate);
        console.log(`⚠️ [分類] ${failed}，換一塊空地`);
    }
    if (!spot) {
        ctx.alert(`⚠️ 從倉庫拿${zhName(name)}：界伏盒放不到地上打開（BOT 旁邊沒有空地），界伏盒先帶在身上`);
        return false;
    }
    try {
        const window = await withTimeout(bot.openContainer(bot.blockAt(spot)), SORT_TIMING.openTimeoutMs, '界伏盒打不開');
        await sleep(SORT_TIMING.afterOpenMs);
        try {
            for (let slot = 0; slot < SHULKER_SLOTS; slot++) {
                const it = window.slots[slot];
                // 留一格給等一下撿回來的界伏盒
                if (!it || it.name !== name || left() <= 0 || windowFree(window) <= keepFree + 1 || !ctx.isActive()) continue;
                await deps.shiftClick(bot, slot);
            }
        } finally {
            window.close();
        }
    } catch (err) {
        console.log(`⚠️ [分類] 開界伏盒拿${zhName(name)}失敗：${errorMessage(err)}`);
    }
    await sleep(SORT_TIMING.clickPauseMs);
    const failed = await deps.breakShulker(ctx, spot);
    if (failed) {
        ctx.alert(`⚠️ 從倉庫拿${zhName(name)}：界伏盒${failed}，請去看一下`);
        return false;
    }
    const got = countOf(bot, name) - before;
    // 還有剩：放回原本那層（裝到一半）；拿空了：當補給，收尾放回門口
    if (shulkersWith(bot, name) > 0) {
        if (!(await deps.walkTo(ctx, map.frontOf(s, layerPos(entry, 0))))) return false;
        const deposited = await deps.depositShulker(ctx, entry, layer, name);
        if (deposited !== true) ctx.alert(`⚠️ 從倉庫拿${zhName(name)}：剩下的界伏盒放不回箱子（${deposited}），先帶在身上`);
        else {
            entry.partial = true;
            save(ctx);
        }
    }
    if (got > 0) console.log(`📥 [分類] 從界伏盒拿了 ${zhName(name)}×${got}`);
    else console.log(`⚠️ [分類] 打開界伏盒卻沒拿到${zhName(name)}（背包太滿或打不開），這層不再開下一盒`);
    return got > 0;
}

/**
 * 已經在倉儲區：從 name 的箱子拿最多 left() 個（先拿散裝，不夠再開只裝這種物品的界伏盒）。回傳拿不到的原因，拿到了回傳 null。
 */
async function takeItemHere(ctx, name, left, keepFree) {
    const entry = ctx.map.items[name];
    if (!entry) return `倉庫沒有${zhName(name)}的箱子`;
    if (!(await deps.walkTo(ctx, map.frontOf(ctx.s, layerPos(entry, 0))))) return `走不到${zhName(name)}的箱子 ${posText(layerPos(entry, 0))} 前面`;
    for (let layer = entry.layers - 1; layer >= 0 && left() > 0 && ctx.isActive(); layer--) {
        await takeLooseFrom(ctx, entry, layer, name, left, keepFree);
        for (let k = 0; k < SHULKER_SLOTS && left() > 0 && ctx.isActive(); k++) {
            if (!(await takeFromBoxInLayer(ctx, entry, layer, name, left, keepFree))) break;
        }
    }
    return null;
}

/**
 * 從地下倉儲拿 name 最多 amount 個（任務用，例如合成循環缺紅石粉）：先拿散裝，不夠就把只裝這種物品的界伏盒
 * 拿出來放地上打開拿、敲回來放回原本那層。拿到的帶在身上（不會當成雜物存回去），背包留 keepFree 格。
 * @returns {Promise<{ok: boolean, got: number, reason?: string}>}
 */
async function takeFromStorage(bot, name, amount, isActive, { keepFree = 3 } = {}) {
    if (!sortEnabled() && !(await autoSetup(bot, isActive))) return { ok: false, got: 0, reason: '沒有設定地下倉儲' };
    return withTrip(bot, isActive, async (ctx) => {
        ctx.tripLabel = `任務拿${zhName(name)}`;
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, got: 0, reason: arrived };
        const start = snapshot(bot);
        const before = countOf(bot, name);
        const got = () => countOf(bot, name) - before;
        let reason = null;
        try {
            reason = await takeItemHere(ctx, name, () => amount - got(), keepFree);
        } finally {
            if (ctx.isActive()) {
                await recoverPlacedShulkers(ctx);
                await returnSupplies(ctx);
            }
        }
        const n = got();
        const entry = ctx.map.items[name];
        ledger(ctx, `${zhName(name)}的箱子${entry ? ` ${posText(layerPos(entry, 0))}` : ''}`, start);
        if (n > 0) console.log(`📥 [分類] 從地下倉儲拿了 ${zhName(name)}×${n}`);
        return n > 0 ? { ok: true, got: n } : { ok: false, got: 0, reason: reason || `倉庫的${zhName(name)}箱子裡沒有了` };
    });
}

/**
 * 到地下倉儲拿材料、用門口的工作台做 count 個 product（任務用，例如繁殖區箱子沒釣竿：拿線和木棍做釣竿）。
 * 材料照遊戲配方算（每份要幾個）；木棍倉庫不夠，就用門口原木箱的木板／原木做（跟做告示牌一樣）。
 * 做好的帶在身上；多拿、多做的木頭材料放回原木箱。
 * @returns {Promise<{ok: boolean, made: number, reason?: string}>} made：身上多了幾個 product
 */
async function craftFromStorage(bot, product, count, isActive, { keepFree = 3 } = {}) {
    const item = bot.registry.itemsByName[product];
    if (!item) return { ok: false, made: 0, reason: `沒有 ${product} 這種物品` };
    const recipe = (bot.recipesAll(item.id, null, true) || [])[0];
    if (!recipe) return { ok: false, made: 0, reason: `找不到${zhName(product)}的配方` };
    if (!sortEnabled() && !(await autoSetup(bot, isActive))) return { ok: false, made: 0, reason: '沒有設定地下倉儲' };
    const crafts = Math.ceil(count / (recipe.result.count || 1));
    // 每份要的材料（delta 負的是材料）
    const needs = recipe.delta.filter((d) => d.count < 0).map((d) => ({ name: bot.registry.items[d.id].name, amount: -d.count * crafts }));
    return withTrip(bot, isActive, async (ctx) => {
        ctx.tripLabel = `任務做${zhName(product)}`;
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, made: 0, reason: arrived };
        const start = snapshot(bot);
        const before = countOf(bot, product);
        const made = () => countOf(bot, product) - before;
        let reason = null;
        try {
            reason = await trackWood(ctx, async () => {
                for (const { name, amount } of needs) {
                    if (!ctx.isActive()) return 'cancelled';
                    if (countOf(bot, name) >= amount) continue;
                    const why = await takeItemHere(ctx, name, () => amount - countOf(bot, name), keepFree);
                    if (countOf(bot, name) >= amount) continue;
                    if (name === 'stick' && ctx.places.wood) {
                        // 倉庫的木棍不夠：先看原木箱有沒有現成的，再用木板（每份 2 片做 4 根）做
                        await deps.takeFromWoodBox(ctx, (it) => it.name === 'stick', amount - countOf(bot, 'stick'), '木棍');
                        if (countOf(bot, 'stick') < amount && ctx.places.table) {
                            const failed = await craftFromPlanks(ctx, 'stick', Math.ceil((amount - countOf(bot, 'stick')) / 4), 2);
                            if (failed) return `${zhName(name)}不夠（倉庫：${why || '箱子裡不夠'}；自己做：${failed}）`;
                        }
                        if (countOf(bot, 'stick') >= amount) continue;
                    }
                    return `${zhName(name)}不夠：要 ${amount} 個，身上 ${countOf(bot, name)} 個（倉庫：${why || '箱子裡不夠'}）`;
                }
                if (!ctx.places.table) return `門口附近 ${SORT_TIMING.tableSearchDistance} 格找不到工作台`;
                const done = await deps.craftAtTable(ctx, product, needs.map((n) => n.name));
                if (!done) return `用門口的工作台做${zhName(product)}失敗：${getLastCraftFailure() || '沒有記下原因'}`;
                return null;
            });
        } catch (err) {
            reason = errorMessage(err);
        } finally {
            if (ctx.isActive()) {
                await recoverPlacedShulkers(ctx);
                await returnSupplies(ctx);
            }
        }
        ledger(ctx, `做${zhName(product)}`, start);
        const n = made();
        if (n > 0) console.log(`🔨 [分類] 用倉庫的材料做了 ${zhName(product)}×${n}`);
        if (n >= count) return { ok: true, made: n };
        if (n > 0) {
            console.log(`⚠️ [分類] 只做出 ${n} 個${zhName(product)}（要 ${count} 個：${reason || '材料不夠'}），先用這些`);
            return { ok: true, made: n };
        }
        return { ok: false, made: 0, reason: reason || `沒做出${zhName(product)}` };
    });
}

// ── 進入點 ─────────────────────────────────────────────────────────

/**
 * 分類身上的雜物。成功（要分類的都存好了）回傳 ok: true；沒設定、傳送不到、補給用完…回傳 ok: false 和原因，
 * 呼叫端可以改回舊的倉儲區存倉。
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function sortInventory(bot, isActive) {
    return withTrip(bot, isActive, async (ctx) => {
        await moveOffhandToInventory(bot);
        if (!items(bot).some((it) => isSortable(it) || isJunk(it) || packedName(it) || isMixedShulker(it))) {
            console.log('ℹ️ [分類] 身上沒有要分類的東西');
            return { ok: true };
        }
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, reason: arrived };
        // 混裝的界伏盒一般存倉不拆：收尾時整盒放進佇列區（要拆請 sortqueue）
        const stop = await sortCarried(ctx);
        return finishTrip(ctx, stop);
    });
}

/**
 * sortqueue：到倉儲區，把「佇列區」箱子裡的雜物一趟一趟搬出來分類，直到佇列區空了。
 * 裝了東西的界伏盒：只裝一種的整盒放進那種物品的箱子；混裝的放地上打開拿出來再分類，拆空的當補給。
 * BOT 自己要用的東西（工具、牛排、釣竿）不搬。
 * @returns {Promise<{ok: boolean, reason?: string, summary?: string}>}
 */
async function sortQueue(bot, isActive) {
    return withTrip(bot, isActive, async (ctx) => {
        ctx.tripLabel = '分類佇列區';
        await moveOffhandToInventory(bot);
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, reason: arrived };
        const queues = findOwnerContainers(bot, ctx.s.QUEUE_SIGN);
        if (queues.length === 0) return { ok: false, reason: `附近找不到「${config.SIGN_OWNER} ${ctx.s.QUEUE_SIGN}」告示牌的箱子。${describeNearbySigns(bot)}` };
        console.log(`📋 [分類佇列] 佇列區 ${queues.length} 個箱子：${queues.map(posText).join('、')}`);

        let stop = null;
        for (let round = 0; round < SORT_TIMING.queueMaxRounds && isActive(); round++) {
            const before = bagSignature(bot);
            stop = await unpackMixed(ctx);
            if (stop) break;
            stop = await sortCarried(ctx);
            if (stop) break;
            if (!isActive()) break;
            // 拆空的界伏盒先放回「空界伏盒」箱子，不佔背包（裝東西時要用會再去拿）
            await putAllInto(ctx, ctx.places.shulker, isEmptyShulker, '分類放回空界伏盒');
            // 還有混裝的界伏盒（上一輪背包不夠拆完）就先拆；不然去佇列區拿下一批
            const mixedLeft = items(bot).some(isMixedShulker);
            const took = mixedLeft && bagSignature(bot) !== before ? 0 : await takeFromQueue(ctx, queues);
            if (!isActive()) break;
            if (took === 0 && !mixedLeft) break; // 佇列區空了
            if (took === 0 && bagSignature(bot) === before) {
                stop = mixedLeft ? '身上有混裝的界伏盒，但背包空不出位置拆開' : '佇列區的東西搬不出來（背包滿了？）';
                break;
            }
        }
        const left = queueLeftover(ctx);
        const result = await finishTrip(ctx, stop);
        if (result.reason === 'cancelled') return result;
        const summary = `📋 佇列區分類${stop ? '停下來了' : '完成'}：存好 ${ctx.stored.join('、') || '（沒有）'}${left ? `；佇列區還留著：${left}` : ''}`;
        console.log(`📣 [分類佇列] ${summary}`); // 呼叫端會回覆主人
        return { ...result, summary };
    });
}

/**
 * sortcheck：到倉儲區巡一遍，自動修正——箱子上面多出來的立式告示牌敲掉、之前記成「擋住」現在空了的格子重新開放、
 * 地上留下的界伏盒撿回來、箱子正面沒告示牌的補貼；箱子不見了的列出來。
 * @returns {Promise<{ok: boolean, reason?: string, summary?: string}>}
 */
async function sortCheck(bot, isActive) {
    return withTrip(bot, isActive, async (ctx) => {
        ctx.tripLabel = '倉庫檢查';
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, reason: arrived };
        const done = [];

        const stray = straySigns(bot, ctx.s, ctx.map);
        let removed = 0;
        for (const pos of stray) {
            if (!isActive()) break;
            try {
                if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4) {
                    await withSafeMovements(bot, () => withTimeout(bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 2)), SORT_TIMING.walkTimeoutMs, '走路逾時'));
                }
                await withTimeout(bot.dig(bot.blockAt(pos), true), SORT_TIMING.digTimeoutMs, '敲告示牌逾時');
                removed += 1;
            } catch (err) {
                ctx.notes.push(`${posText(pos)} 箱子上的告示牌敲不掉：${errorMessage(err)}`);
            } finally {
                haltBot(bot);
            }
        }
        if (stray.length > 0) done.push(`敲掉箱子上多出來的告示牌 ${removed} 塊`);

        const freed = unblockSlots(ctx);
        if (freed.length > 0) done.push(`重新開放之前擋住的格子：第 ${freed.join('、')} 格（新物品會先補這些）`);
        const unlabeled = await adoptUnlabeled(ctx);
        if (unlabeled.adopted.length > 0) done.push(`告示牌沒字的箱子，開箱認出來加回清單：${unlabeled.adopted.join('、')}（收尾補貼告示牌）`);
        if (unlabeled.notes.length > 0) done.push(...unlabeled.notes);
        // 還是擋住的：說是什麼擋住（清掉之後再 sortcheck 一次就會開放）
        const stillBlocked = (ctx.map.blocked || []).map((index) => `第 ${index} 格（${slotProblem(bot, ctx.s, map.slotBase(ctx.s, index)) || '區塊沒載入'}）`);
        if (stillBlocked.length > 0) done.push(`還擋著不能放箱子：${stillBlocked.join('、')}`);

        const gone = Object.entries(ctx.map.items).filter(([, e]) => {
            const block = bot.blockAt(new Vec3(...e.pos));
            return block && block.name !== 'chest';
        }).map(([name, e]) => `${zhName(name)} ${posText(new Vec3(...e.pos))}`);
        if (gone.length > 0) done.push(`箱子不見了（清單還記著）：${gone.join('、')}`);

        const signsBefore = missingSigns(bot, ctx.s, ctx.map).length;
        const shulkersBefore = (ctx.map.placedShulkers || []).length;
        const result = await finishTrip(ctx, null); // 收尾會撿界伏盒、補貼告示牌、補給放回門口
        if (result.reason === 'cancelled') return result;
        if (signsBefore > 0) done.push(`補貼告示牌：${signsBefore - missingSigns(bot, ctx.s, ctx.map).length} / ${signsBefore} 個`);
        if (shulkersBefore > 0) done.push(`撿回地上的界伏盒：${shulkersBefore - (ctx.map.placedShulkers || []).length} / ${shulkersBefore} 個`);
        const summary = `🔍 倉庫檢查完成：${done.length > 0 ? done.join('；') : '都正常，沒有要修的'}`;
        console.log(`📣 [分類檢查] ${summary}`);
        return { ok: true, summary };
    });
}

/**
 * 箱子裡裝的是什麼：散裝、界伏盒裡的都算。只有一種回傳 { name }；空的 { empty: true }；好幾種 { mixed: [名稱] }。
 * @param {Array<any>} slots 箱子的格子（不含背包那段）
 */
function identifyContents(slots) {
    const names = new Set();
    for (const it of slots) {
        if (!it) continue;
        if (isShulker(it.name)) (shulkerContents(it) || []).forEach((e) => names.add(e.name));
        else names.add(it.name);
    }
    if (names.size === 0) return { empty: true };
    return names.size === 1 ? { name: [...names][0] } : { mixed: [...names] };
}

/**
 * sortcheck：記成「擋住」的格子裡有箱子、告示牌卻看不懂（12/28 實測：放完箱子貼告示牌，寫完字讀回來是空白，
 * 之後照告示牌對齊清單就把這格當成別人的箱子擋住，東西還在裡面卻找不到）。開箱看裡面：
 * 只有一種東西、清單又沒有它的箱子 → 照它加回清單（收尾 fixMissingSigns 會敲掉空白告示牌重貼）；
 * 空的、混著好幾種、清單已經有別的箱子 → 回報，不動。
 * @returns {Promise<{adopted: string[], notes: string[]}>}
 */
async function adoptUnlabeled(ctx) {
    const { bot, s } = ctx;
    const adopted = [];
    const notes = [];
    const owned = new Set(Object.values(ctx.map.items).map((entry) => entry.slot));
    for (const index of [...(ctx.map.blocked || [])]) {
        if (!ctx.isActive()) break;
        const base = map.slotBase(s, index);
        const block = bot.blockAt(base);
        if (!block || block.name !== 'chest' || owned.has(index)) continue;
        const words = getSignText(bot.blockAt(map.frontOf(s, base))).split(/\s+/).map((w) => w.trim().toLowerCase()).filter(Boolean);
        if (words.some((w) => /^[a-z0-9_]+$/.test(w) && bot.registry.itemsByName[w])) continue; // 告示牌看得懂：是重複的箱子，不是這種
        const chest = await openChestNearby(bot, block, () => !ctx.isActive(), { navigate: true });
        if (!chest) {
            notes.push(`第 ${index} 格 ${posText(base)} 告示牌沒字、箱子打不開，不知道裝什麼`);
            continue;
        }
        let found;
        try {
            found = identifyContents(chest.slots.slice(0, chest.inventoryStart));
        } finally {
            chest.close();
        }
        await sleep(SORT_TIMING.clickPauseMs);
        if (found.empty) {
            notes.push(`第 ${index} 格 ${posText(base)} 是告示牌沒字的空箱子（拆掉箱子和告示牌，再 sortcheck 就會開放這格）`);
            continue;
        }
        if (found.mixed) {
            notes.push(`第 ${index} 格 ${posText(base)} 告示牌沒字、裡面混著 ${found.mixed.map(zhName).join('、')}，沒辦法自動認，要手動整理`);
            continue;
        }
        const name = found.name;
        if (ctx.map.items[name]) {
            notes.push(`第 ${index} 格 ${posText(base)} 告示牌沒字、裝的是${zhName(name)}，但清單裡${zhName(name)}已經有第 ${ctx.map.items[name].slot} 格，先不動（要合併請手動搬）`);
            continue;
        }
        let layers = 1;
        while (layers < s.MAX_LAYERS && bot.blockAt(base.offset(0, layers, 0)) && bot.blockAt(base.offset(0, layers, 0)).name === 'chest') layers++;
        const partner = bot.blockAt(partnerOf(s, base));
        const double = Boolean(partner && partner.name === 'chest' && !doubleProblem(bot, base, partnerOf(s, base)));
        ctx.map.items[name] = { slot: index, pos: [base.x, base.y, base.z], layers, partial: false, double, zh: zhName(name) };
        ctx.map.blocked = ctx.map.blocked.filter((i) => i !== index);
        owned.add(index);
        adopted.push(`第 ${index} 格 ${zhName(name)}`);
        console.log(`🔎 [分類檢查] 第 ${index} 格 ${posText(base)} 告示牌沒字，開箱看是${zhName(name)}，加回清單`);
        save(ctx);
    }
    return { adopted, notes };
}

/** 倉儲清單裡每個箱子最上層上面那格，是立式告示牌的（不是 BOT 該貼的地方）：座標列表。 */
function straySigns(bot, s, data) {
    const result = [];
    for (const entry of Object.values(data.items)) {
        const pos = layerPos(entry, entry.layers || 1);
        const block = bot.blockAt(pos);
        if (block && block.name.includes('sign') && !block.name.includes('wall')) result.push(pos);
    }
    return result;
}

/** 之前記成「擋住」的格子，現在檢查是空的就從清單拿掉（新物品照順序會先補這些）。回傳開放了哪幾格。 */
function unblockSlots(ctx) {
    const freed = [];
    ctx.map.blocked = (ctx.map.blocked || []).filter((index) => {
        if (slotUsable(ctx.bot, ctx.s, map.slotBase(ctx.s, index)) === true) {
            freed.push(index);
            return false;
        }
        return true;
    });
    if (freed.length > 0) save(ctx);
    return freed;
}

/** 建 ctx、讀倉儲清單，跑 work；同時記下伺服器「沒有許可」之類的訊息（放方塊失敗時附在錯誤裡）。 */
async function withTrip(bot, isActive, work, label = '存倉') {
    const s = settings();
    const problem = map.layoutProblem(s);
    if (problem) return { ok: false, reason: problem };

    const denials = [];
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (position === 'system' && !text.includes(' -> ') && /許可|權限|領地/.test(text)) denials.push({ text, at: Date.now() });
    };
    const ctx = {
        bot, s, isActive, file: map.mapPath(s), map: null, places: {}, stored: [], skipped: [], notes: [], woodExtra: {},
        ledger: [], startItems: snapshot(bot), arrived: false,
        // 身上還沒放進箱子的界伏盒裡裝了多少 name（不算存好）
        heldBack: (name) => items(bot).filter((it) => holdsOnly(it, name)).reduce((sum, it) => sum + shulkerContents(it).reduce((n, e) => n + e.count, 0), 0),
        alert: (text) => { console.log(`📣 [分類] ${text}`); notifyMaster(bot, text); },
        denial: () => {
            const last = denials[denials.length - 1];
            return last && Date.now() - last.at <= SORT_TIMING.denialWindowMs ? last.text : null;
        }
    };
    // 同一台電腦另一隻 BOT 在用倉儲就等它用完（一起分類會把對方放在地上的界伏盒撿走、互相蓋掉倉儲清單）
    const lock = await acquireStorageLock(ctx.file, {
        owner: bot.username || '?', label, isActive, waitMs: SORT_TIMING.lockWaitMs, pollMs: SORT_TIMING.lockPollMs,
        onWait: (holder) => console.log(`⏳ [分類] ${holder.owner || '另一隻 BOT'} 正在用地下倉儲（${holder.label || '?'}），等它用完再去`)
    });
    if (lock.cancelled) return { ok: false, reason: 'cancelled' };
    if (lock.busy) return { ok: false, reason: `${lock.busy.owner || '另一隻 BOT'} 在用地下倉儲，等了 ${Math.round(SORT_TIMING.lockWaitMs / 60000)} 分鐘還沒用完` };
    try {
        ctx.map = map.loadMap(ctx.file);
    } catch (err) {
        lock.release();
        return { ok: false, reason: errorMessage(err) };
    }
    if (typeof bot.on === 'function') bot.on('messagestr', onMessage);
    try {
        return await work(ctx);
    } finally {
        lock.release();
        if (typeof bot.removeListener === 'function') bot.removeListener('messagestr', onMessage);
        try {
            writeLedger(ctx, ctx.tripLabel || label);
        } catch (err) {
            console.log(`⚠️ [分類] 倉儲進出帳寫入失敗：${errorMessage(err)}`);
        }
    }
}

/** 放方塊失敗時，伺服器剛說過「沒有許可」就附上（多半是領地沒給 BOT 建造權限）。 */
function withDenial(ctx, text) {
    const denial = ctx.denial ? ctx.denial() : null;
    return denial ? `${text}。伺服器說：「${denial}」→ 請在領地給 ${ctx.bot.username} 建造權限` : text;
}

/** 鎬子 → 分流 → 傳送到倉儲區 → 找門口的箱子。回傳 null 代表好了，不然回傳原因。 */
async function arriveAtStorage(ctx) {
    const { bot, s, isActive } = ctx;
    const pickaxe = await ensurePickaxe(bot, isActive);
    if (pickaxe) return pickaxe;

    const shard = await ensureShard(bot, s.SHARD, isActive, { label: '分類' });
    if (!shard.ok) return shard.reason;

    // 確認傳送到了（收到「已抵達」或被傳到遠處）；/homes 的訊息可能不同，沒確認到也照樣找門口的箱子
    const arrived = await warpHome(bot, isActive, { command: s.COMMAND, label: '到地下倉儲區', timing: { attempts: 1, arriveWaitMs: Math.max(s.WAIT * 1000, 10000) } });
    if (!isActive()) return 'cancelled';
    // 剛傳送到，告示牌所在的區塊可能還沒載入：等幾秒再找
    await waitForCondition(() => Boolean(findOwnerContainer(bot, s.SUPPLY.shulker)), arrived ? 5000 : 8000, () => !isActive(), 500);
    if (!isActive()) return 'cancelled';

    for (const kind of ['chest', 'sign', 'shulker', 'wood', 'stash']) ctx.places[kind] = findOwnerContainer(bot, s.SUPPLY[kind]);
    ctx.places.trash = findOwnerContainer(bot, s.TRASH_SIGN);
    ctx.places.table = findTable(bot);
    ctx.places.queues = findOwnerContainers(bot, s.QUEUE_SIGN);
    ctx.arrived = true; // 到倉庫了：這趟要寫倉儲進出帳
    if (!ctx.places.shulker) {
        const scene = describeNearbySigns(bot);
        console.log(`🔍 [分類] 找不到門口的「${s.SUPPLY.shulker}」箱子：${scene}`);
        return `送了 ${s.COMMAND} 後附近找不到「${config.SIGN_OWNER} ${s.SUPPLY.shulker}」告示牌的箱子。${scene}`;
    }
    const missing = ['wood', 'trash'].filter((key) => !ctx.places[key]).map((key) => (key === 'trash' ? s.TRASH_SIGN : s.SUPPLY.wood));
    if (missing.length > 0) console.log(`ℹ️ [分類] 門口沒找到：${missing.map((m) => `「${config.SIGN_OWNER} ${m}」`).join('、')}（${describeNearbySigns(bot)}）`);
    const at = (pos) => (pos ? posText(pos) : '沒有');
    console.log(`🧭 [分類] 門口：空界伏盒 ${at(ctx.places.shulker)}、原木 ${at(ctx.places.wood)}、工作台 ${at(ctx.places.table)}、`
        + `暫存區 ${at(ctx.places.stash)}、垃圾桶 ${at(ctx.places.trash)}`);
    // 清單對齊遊戲裡的告示牌（另一台電腦加的箱子、疊的層數）
    const sync = syncWithSigns(bot, s, ctx.map);
    if (sync.added.length + sync.updated.length + sync.duplicates.length + sync.unknown.length > 0) {
        save(ctx);
        const parts = [
            sync.added.length ? `加進清單：${sync.added.join('、')}` : '',
            sync.updated.length ? `更新：${sync.updated.join('、')}` : '',
            sync.unknown.length ? `看不懂告示牌的箱子：${sync.unknown.join('、')}` : ''
        ].filter(Boolean);
        if (parts.length) console.log(`🔄 [分類] 倉儲清單對齊告示牌：${parts.join('；')}`);
        ctx.notes.push(...sync.duplicates);
    }
    if (Object.keys(ctx.map.items).length === 0) {
        // 清單還是空的（換電腦後照告示牌也找不到）：說清楚看到什麼，不然 sortcheck 只會說「沒有異常」
        const text = `倉儲清單是空的，照告示牌也沒找到物品箱子：${scanText(sync.scanned)}`;
        console.log(`🔍 [分類] ${text}；起點 ${JSON.stringify(s.ORIGIN)} 面向 ${s.FACING}、一排往 ${s.ROW_DIR}、下一排往 ${s.NEXT_ROW_DIR}`);
        ctx.notes.push(text);
    }
    await recoverPlacedShulkers(ctx);
    // 之前記成「擋住」的格子，現在空了就重新開放（新物品照順序會先補）
    const freed = unblockSlots(ctx);
    if (freed.length > 0) console.log(`🧹 [分類] 之前擋住的第 ${freed.join('、')} 格現在空了，重新開放`);
    return isActive() ? null : 'cancelled';
}

// ── 廢土物品堆疊 ───────────────────────────────────────────────────
// 廢土可以把原版不能疊的東西（空界伏盒、馬鞍、不死圖騰、藥水…）疊成一疊：手拿數量最少的那疊，蹲下左鍵點地板，
// 身上同種的全部合併。哪些能疊不確定：原版不能疊的都試，試 stackTries 次沒反應就記進倉儲清單的 noStack，下次不試。

/** 堆疊用的分組：ID 和內容（NBT，例如藥水種類、附魔）都一樣才算同一種，內容不同本來就疊不起來。 */
const stackKey = (it) => `${it.name}|${it.nbt ? JSON.stringify(it.nbt) : ''}`;

/**
 * 身上可以試著堆疊的：原版一疊只能 1 個、同一種（ID＋內容一樣）有 2 疊以上、不是工具（有耐久的不碰）、
 * 不是 BOT 自己要用的、界伏盒只算空的、沒標過不能疊。回傳 [{ name, key, stacks }]。
 */
function stackCandidates(bot, noStack = []) {
    const skip = new Set(noStack);
    const groups = new Map();
    for (const it of items(bot)) {
        const info = bot.registry.itemsByName[it.name];
        if (!info || info.stackSize !== 1 || info.maxDurability || isProtectedItem(it.name) || skip.has(it.name)) continue;
        if (isShulker(it.name) && !isEmptyShulker(it)) continue;
        const key = stackKey(it);
        if (!groups.has(key)) groups.set(key, { name: it.name, key, stacks: [] });
        groups.get(key).stacks.push(it);
    }
    return [...groups.values()].filter((g) => g.stacks.length >= 2);
}

/**
 * 手拿 item，蹲下左鍵點方塊（送「開始挖掘」再馬上「取消」）。倉儲區的黑色羊毛地板這樣被挖掉過，
 * 所以只點夠硬的方塊（見 core/floorClick.js）：腳下軟就點旁邊硬的地板、箱子或牆。
 */
async function sneakClickFloor(bot, item) {
    const floor = findSafeClickBlock(bot);
    if (!floor) return false;
    if (!(await equipToHand(bot, item))) return false;
    bot.setControlState('sneak', true);
    try {
        await sleep(100);
        await bot.lookAt(floor.position.offset(0.5, 1, 0.5), true);
        bot._client.write('block_dig', { status: 0, location: floor.position, face: 1 });
        bot.swingArm();
        bot._client.write('block_dig', { status: 1, location: floor.position, face: 1 });
        await sleep(250);
    } finally {
        bot.setControlState('sneak', false);
    }
    return true;
}

/**
 * 身上原版不能疊的東西試著用廢土堆疊合併（騰出背包格子）。同一種（ID＋內容一樣）試 stackTries 次都沒合併，
 * 這種物品記進 noStack，下次不試。
 */
async function stackUnstackables(ctx, deps = {}) {
    const { bot } = ctx;
    const click = deps.sneakClickFloor || sneakClickFloor;
    const sync = deps.syncInventory || syncInventory;
    const candidates = stackCandidates(bot, ctx.map.noStack);
    if (candidates.length > 0 && !deps.sneakClickFloor && !findSafeClickBlock(bot)) {
        // 身邊只有軟方塊（例如羊毛地板）：這趟不堆疊，也不要記成不能堆疊
        console.log(`🧱 [分類] 腳下 ${describeBlock(bot.blockAt(bot.entity.position.offset(0, -0.5, 0).floored()))} 太軟、旁邊也沒有硬方塊可以點，這趟不試廢土堆疊`);
        return;
    }
    for (const { name, key } of candidates) {
        if (!ctx.isActive()) return;
        const same = () => items(bot).filter((it) => stackKey(it) === key);
        const before = same().length;
        let merged = false;
        for (let attempt = 0; attempt < SORT_TIMING.stackTries && !merged && ctx.isActive(); attempt++) {
            // 要拿數量最少的那疊（有好幾疊時拿別疊沒反應）
            const smallest = same().sort((a, b) => a.count - b.count)[0];
            if (!smallest || !(await click(bot, smallest))) break;
            await waitForCondition(() => same().length < before, SORT_TIMING.stackWaitMs, () => !ctx.isActive(), 200);
            await sync(bot);
            merged = same().length < before;
        }
        if (merged) {
            console.log(`🧱 [分類] 廢土堆疊：${zhName(name)} ${before} 疊 → ${same().length} 疊`);
        } else if (ctx.isActive()) {
            ctx.map.noStack = [...new Set([...(ctx.map.noStack || []), name])];
            save(ctx);
            console.log(`🧱 [分類] ${zhName(name)} 試了 ${SORT_TIMING.stackTries} 次廢土堆疊都沒反應，記成不能堆疊，下次不試`);
        }
    }
}

/** 分類身上帶的：丟垃圾 → 背包太滿先暫放 → 一種一種存（含只裝一種的界伏盒）→ 暫放的拿回來再存。停下來回傳原因。 */
async function sortCarried(ctx) {
    const { bot, isActive } = ctx;
    await throwJunk(ctx);
    await stackUnstackables(ctx); // 原版不能疊的先疊起來，省背包格子
    const stashed = await stashForRoom(ctx);
    if (!isActive()) return 'cancelled';

    let stop = await sortNames(ctx, sortableNames(bot));
    if (!stop && stashed.length > 0 && isActive()) {
        const back = await takeBackStash(ctx, stashed);
        if (back.length > 0) stop = await sortNames(ctx, back);
    } else if (stashed.length > 0 && isActive()) {
        // 分類停下來了：暫放的還是拿回身上（之後照舊回基地存倉）
        await takeBackStash(ctx, stashed);
    }
    if (!stop && isActive()) stop = await drainStash(ctx);
    return isActive() ? stop : 'cancelled';
}

/**
 * 存完身上的再看一次「暫存區」箱子：還有東西（以前分類停在半路、背包太滿沒拿回來）就一批一批拿出來分類
 * （背包留 workSlots 格），直到拿空或分類停下。只看專用的暫存區（原木箱本來就放木頭，不清）。
 * BOT 自己要用的（工具、牛排）不拿；拿出來分不了的（混裝界伏盒）收尾時放進佇列區。
 * @returns {Promise<string|null>} 停下來的原因
 */
async function drainStash(ctx) {
    const { bot } = ctx;
    const pos = ctx.places.stash;
    if (!pos || ctx.stashEmpty) return null;
    const label = ctx.s.SUPPLY.stash;
    for (let round = 0; round < SORT_TIMING.stashDrainRounds; round++) {
        if (!ctx.isActive()) return 'cancelled';
        const before = itemTotals(bot);
        const start = snapshot(bot);
        let left = 0;
        await deps.chestTransaction(bot, bot.blockAt(pos), {
            label: '分類清暫存區',
            isCancelled: () => !ctx.isActive(),
            isDone: () => true,
            work: async (chest) => {
                const slots = chest.slots.slice(0, chest.inventoryStart)
                    .map((it, slot) => (it && !isProtectedItem(it.name) ? slot : -1)).filter((slot) => slot >= 0);
                left = slots.length;
                for (const slot of slots) {
                    if (windowFree(chest) <= SORT_TIMING.workSlots || !ctx.isActive()) break;
                    await deps.shiftClick(bot, slot);
                    left -= 1;
                }
                return undefined;
            }
        });
        await deps.syncInventory(bot);
        ledger(ctx, `「${label}」${posText(pos)}`, start);
        // 多出來的：散裝照名稱；多了界伏盒的話，身上只裝一種的界伏盒都一起分類（分不了的混裝留給佇列區）
        const after = itemTotals(bot);
        const gained = (name) => (after.get(name) || 0) > (before.get(name) || 0);
        const took = new Map();
        for (const it of items(bot)) {
            if (isSortable(it) && gained(it.name)) took.set(it.name, true);
            const packed = packedName(it);
            if (packed && gained(it.name)) took.set(packed, true);
        }
        if (round === 0 && left === 0 && took.size === 0) {
            ctx.stashEmpty = true;
            return null;
        }
        if (took.size === 0) {
            if (left > 0) console.log(`⚠️ [分類] 「${label}」箱子還有 ${left} 格拿不出來（背包只剩 ${bot.inventory.emptySlotCount()} 格空的）`);
            return null;
        }
        console.log(`🧹 [分類] 「${label}」箱子還有東西，拿出來分類：${[...took.keys()].map(zhName).join('、')}${left > 0 ? `（還剩 ${left} 格，下一批）` : ''}`);
        const stop = await deps.sortNames(ctx, [...took.keys()]);
        if (stop) return stop;
        if (left === 0) {
            ctx.stashEmpty = true;
            return null;
        }
    }
    return null;
}

/** 分不完要送去佇列區的：要分類的散裝、只裝一種的界伏盒、混裝的界伏盒（BOT 自己要用的、借來的不算）。 */
const isLeftover = (it) => isSortable(it) || Boolean(packedName(it)) || isMixedShulker(it);

/**
 * 收尾：補給放回門口；分不完的（混裝界伏盒、箱子滿了存不下、任何失敗留下的）放進佇列區，不回基地；
 * 有狀況寫進分類錯誤日誌（logs/分類錯誤/日期.txt）並私訊。
 */
async function finishTrip(ctx, stop) {
    const { bot, isActive } = ctx;
    if (stop === 'cancelled' || !isActive()) {
        console.log('🛑 [分類] 停下來了');
        return { ok: false, reason: 'cancelled' };
    }
    await recoverPlacedShulkers(ctx);
    await fixMissingSigns(ctx);
    await markMixedSigns(ctx);
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    await returnSupplies(ctx);

    console.log(`✅ [分類] 存好：${ctx.stored.join('、') || '（沒有）'}`);
    await returnPackedBoxes(ctx);
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    const problems = [...(stop ? [stop] : []), ...ctx.skipped, ...ctx.notes];
    const queued = await leftoversToQueue(ctx);
    if (problems.length > 0 || queued.length > 0) {
        const file = appendDailyLog('分類錯誤', [
            ...problems.map((p) => `❌ ${p}`),
            ...(queued.length > 0 ? [`📦 放進佇列區：${queued.join('、')}`] : [])
        ]);
        if (file) console.log(`📝 [分類] 狀況記在分類錯誤日誌：${file}`);
    }
    if (problems.length > 0) ctx.alert(`⚠️ 分類倉儲有狀況：${problems.join('；')}${queued.length > 0 ? `。分不完的放進佇列區：${queued.join('、')}` : ''}`);
    const left = items(bot).filter(isLeftover).length;
    if (left > 0) return { ok: false, reason: `${stop ? `${stop}；` : ''}還有 ${left} 疊沒分類（佇列區${ctx.places.queues && ctx.places.queues.length ? '也放不下' : '找不到'}）` };
    return { ok: true, problems };
}

/**
 * 建築用：把身上符合 predicate 的東西（例如空桶）送到地下倉儲的佇列區，佇列區滿了放暫存區。不分類，放完就走。
 * @returns {Promise<{ok: boolean, queue: number, stash: number, reason?: string}>} queue／stash：各放了幾疊
 */
async function putIntoQueue(bot, isActive, predicate, label = '建築') {
    if (!sortEnabled()) return { ok: false, queue: 0, stash: 0, reason: '沒有設定地下倉儲' };
    const result = await withTrip(bot, isActive, async (ctx) => {
        ctx.tripLabel = `${label}送回佇列區`;
        const arrived = await arriveAtStorage(ctx);
        if (arrived) return { ok: false, queue: 0, stash: 0, reason: arrived };
        let queue = 0;
        for (const pos of ctx.places.queues || []) {
            if (!isActive() || !items(bot).some(predicate)) break;
            queue += await putAllInto(ctx, pos, predicate, `${label}放進佇列區`);
        }
        let stash = 0;
        if (isActive() && items(bot).some(predicate) && ctx.places.stash) stash = await putAllInto(ctx, ctx.places.stash, predicate, `${label}放進暫存區`);
        const left = items(bot).some(predicate);
        const where = [(ctx.places.queues || []).length === 0 ? '找不到佇列區' : '', !ctx.places.stash ? '找不到暫存區' : ''].filter(Boolean).join('、');
        return { ok: !left, queue, stash, ...(left ? { reason: `佇列區、暫存區放不下${where ? `（${where}）` : ''}` } : {}) };
    }, `${label}送回佇列區`);
    return { queue: 0, stash: 0, ...result };
}

/** 身上分不完的放進佇列區（照順序一個箱子放滿換下一個）。回傳放了哪些（中文名×數量）。 */
async function leftoversToQueue(ctx) {
    const { bot } = ctx;
    const queues = ctx.places.queues || [];
    if (queues.length === 0 || !items(bot).some(isLeftover)) return [];
    const before = new Map();
    const beforeItems = snapshot(bot);
    for (const it of items(bot).filter(isLeftover)) before.set(it.name, (before.get(it.name) || 0) + it.count);
    for (const pos of queues) {
        if (!ctx.isActive() || !items(bot).some(isLeftover)) break;
        await putAllInto(ctx, pos, isLeftover, '分類放進佇列區');
    }
    const after = new Map();
    for (const it of items(bot).filter(isLeftover)) after.set(it.name, (after.get(it.name) || 0) + it.count);
    const moved = [...before].map(([name, n]) => [name, n - (after.get(name) || 0)]).filter(([, n]) => n > 0);
    const { gone } = itemsDelta(beforeItems, snapshot(bot));
    if (gone) console.log(`📦 [分類] 分不完的放進佇列區：${gone}`);
    return gone ? gone.split('、') : moved.map(([name, n]) => `${zhName(name)}×${n}`);
}

/** 倉儲清單裡的箱子（區塊有載入、箱子還在）正面沒有告示牌、或告示牌沒寫字的：[{ name, base, blank? }]。 */
function missingSigns(bot, s, data) {
    const result = [];
    for (const [name, entry] of Object.entries(data.items)) {
        const base = new Vec3(...entry.pos);
        const chest = bot.blockAt(base);
        const front = bot.blockAt(map.frontOf(s, base));
        if (!chest || !front || chest.name !== 'chest') continue;
        if (!front.name.includes('sign')) result.push({ name, base });
        else if (isBlankSign(front)) result.push({ name, base, blank: true });
    }
    return result;
}

/**
 * 每趟收尾檢查一次：有箱子沒貼到告示牌（之前貼失敗，或被敲掉）就補貼。每趟最多補 maxSignFixes 個。
 */
async function fixMissingSigns(ctx) {
    const missing = missingSigns(ctx.bot, ctx.s, ctx.map).slice(0, SORT_TIMING.maxSignFixes);
    if (missing.length === 0) return;
    const blank = missing.filter((m) => m.blank).length;
    console.log(`🪧 [分類] 有 ${missing.length} 個箱子沒貼告示牌${blank > 0 ? `（其中 ${blank} 個有告示牌但沒寫字，會敲掉重貼）` : ''}，補貼：${missing.map((m) => zhName(m.name)).join('、')}`);
    for (const { name, base } of missing) {
        if (!ctx.isActive()) return;
        const lack = await ensureSupply(ctx, { sign: 1 });
        if (lack) {
            if (lack.stop !== 'cancelled') ctx.notes.push(`補貼告示牌時拿不到告示牌：${lack.stop}`);
            return;
        }
        if (!(await walkTo(ctx, map.frontOf(ctx.s, base)))) {
            ctx.notes.push(`走不到 ${zhName(name)} 的箱子 ${posText(base)} 前面補貼告示牌`);
            continue;
        }
        await placeSign(ctx, base, name);
    }
}

/**
 * 收尾：這趟混進新版物品的箱子，告示牌敲掉重貼、多寫一行「（混裝）」。貼上了記進清單，之後不再重貼。
 */
async function markMixedSigns(ctx) {
    for (const name of [...(ctx.mixedPending || [])]) {
        if (!ctx.isActive()) return;
        const entry = ctx.map.items[name];
        if (!entry || entry.mixed) continue;
        const base = new Vec3(...entry.pos);
        const lack = await ensureSupply(ctx, { sign: 1 });
        if (lack) {
            if (lack.stop !== 'cancelled') ctx.notes.push(`${zhName(name)} 的告示牌要加註${MIXED_MARK}，但拿不到告示牌：${lack.stop}`);
            return;
        }
        if (!(await walkTo(ctx, map.frontOf(ctx.s, base)))) {
            ctx.notes.push(`走不到 ${zhName(name)} 的箱子 ${posText(base)} 前面加註${MIXED_MARK}`);
            continue;
        }
        entry.mixed = true; // placeSign 照這個多寫一行
        if (await placeSign(ctx, base, name, { replace: true })) {
            ctx.mixedPending.delete(name);
            save(ctx);
        } else {
            entry.mixed = false;
        }
    }
}

// ── 佇列區、界伏盒拆盒 ─────────────────────────────────────────────

/** 只裝一種（可以分類的）物品的界伏盒：回傳那種物品；不是回傳 null。 */
function packedName(item) {
    if (!isShulker(item.name)) return null;
    const contents = shulkerContents(item);
    if (!Array.isArray(contents) || contents.length === 0) return null;
    const name = contents[0].name;
    return contents.every((e) => e.name === name) && isSortable({ name }) ? name : null;
}

/** 裝了東西但不是「只裝一種可分類物品」的界伏盒（混裝、裝廢裝備或工具、讀不懂內容）：要拆開。 */
const isMixedShulker = (item) => isShulker(item.name) && !isEmptyShulker(item) && !packedName(item);

/** 背包內容的簽名：一輪前後一樣代表沒有進展。 */
const bagSignature = (bot) => items(bot).map((it) => `${it.slot}:${it.name}:${it.count}:${isShulker(it.name) ? JSON.stringify(shulkerContents(it)) : ''}`).join('|');

/** 附近寫了「SIGN_OWNER + keyword」的告示牌旁邊的所有容器座標（佇列區可以有好幾個箱子）。 */
function findOwnerContainers(bot, keyword) {
    const found = new Map();
    for (const pos of nearbySigns(bot)) {
        const text = squash(getSignText(bot.blockAt(pos)));
        if (!text.includes(squash(keyword)) || (config.SIGN_OWNER && !text.includes(squash(config.SIGN_OWNER)))) continue;
        const block = containerBeside(bot, pos);
        if (block) found.set(block.position.toString(), block.position.clone());
    }
    return [...found.values()];
}

/** 視窗裡玩家背包那段還有幾格空的（視窗開著時 bot.inventory 不會更新）。 */
const windowFree = (window) => window.slots.slice(window.inventoryStart, window.inventoryEnd).filter((it) => !it).length;

/**
 * 從佇列區搬一批：一格一格 Shift 點進背包，留 workSlots 格給做箱子、放界伏盒用。BOT 自己要用的東西不搬。
 * @returns {Promise<number>} 搬了幾疊
 */
async function takeFromQueue(ctx, queues) {
    const { bot } = ctx;
    let took = 0;
    for (const pos of queues) {
        if (!ctx.isActive() || bot.inventory.emptySlotCount() <= SORT_TIMING.workSlots) break;
        const before = items(bot).length;
        const start = snapshot(bot);
        await runChestTransaction(bot, bot.blockAt(pos), {
            label: '分類拿佇列區',
            isCancelled: () => !ctx.isActive(),
            isDone: () => true,
            work: async (chest) => {
                const inChest = chest.slots.slice(0, chest.inventoryStart);
                ctx.queueKept = ctx.queueKept || new Set();
                inChest.forEach((it) => { if (it && isProtectedItem(it.name)) ctx.queueKept.add(it.name); });
                const slots = inChest.map((it, slot) => (it && !isProtectedItem(it.name) ? slot : -1)).filter((slot) => slot >= 0);
                for (const slot of slots) {
                    if (windowFree(chest) <= SORT_TIMING.workSlots || !ctx.isActive()) break;
                    await shiftClick(bot, slot);
                }
                return undefined;
            }
        });
        await syncInventory(bot);
        ledger(ctx, `「佇列區」${posText(pos)}`, start);
        took += Math.max(0, items(bot).length - before);
    }
    if (took > 0) console.log(`📥 [分類佇列] 從佇列區搬了 ${took} 疊`);
    return took;
}

/** 佇列區沒搬的（BOT 自己要用的工具、牛排、釣竿）：回傳說明文字，沒有回傳 ''。 */
const queueLeftover = (ctx) => [...(ctx.queueKept || [])].map(zhName).join('、');

/**
 * 這格跟 BOT 的身體有沒有重疊（玩家寬 0.6 格，再多留 0.1）。沒站在格子正中央時身體會壓到隔壁那格，
 * 伺服器不准把方塊放在有人的地方（「Server refused to place … the block is still air」）。
 */
function overlapsBot(bot, pos) {
    const { x, z } = bot.entity.position;
    const r = 0.4;
    return x + r > pos.x && x - r < pos.x + 1 && z + r > pos.z && z - r < pos.z + 1;
}

/** 界伏盒放地上打開用的空位：BOT 旁邊 1～3 格、這格和上面是空氣、下面實心，不跟 BOT 身體重疊。exclude：試過放不上去的。 */
function openSpot(bot, exclude = []) {
    const feet = bot.entity.position.floored();
    const spots = [];
    for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
            for (let dz = -3; dz <= 3; dz++) {
                if (dx === 0 && dz === 0) continue;
                const pos = feet.offset(dx, dy, dz);
                if (overlapsBot(bot, pos) || exclude.some((p) => p.equals(pos))) continue;
                if (isAir(bot.blockAt(pos)) && isAir(bot.blockAt(pos.offset(0, 1, 0))) && isFloor(bot.blockAt(pos.offset(0, -1, 0)))) spots.push(pos);
            }
        }
    }
    const center = bot.entity.position;
    return spots.sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(center) - b.offset(0.5, 0, 0.5).distanceTo(center))[0] || null;
}

/**
 * 身上混裝的界伏盒一個一個放地上打開、拿出東西（背包留 workSlots 格）、敲回來。拿不完的下一輪再拆。
 * @returns {Promise<string|null>} 停下來的原因
 */
async function unpackMixed(ctx) {
    const { bot } = ctx;
    for (;;) {
        if (!ctx.isActive()) return 'cancelled';
        const box = items(bot).find(isMixedShulker);
        if (!box || bot.inventory.emptySlotCount() <= SORT_TIMING.workSlots) return null;
        // 放不上去（例如剛好有東西擋著）就換一塊空地，最多試 3 塊
        const tried = [];
        let spot = null;
        let placeError = null;
        for (let attempt = 0; attempt < 3 && ctx.isActive(); attempt++) {
            const candidate = openSpot(bot, tried);
            if (!candidate) break;
            placeError = await placeShulker(ctx, box, candidate);
            if (!placeError) {
                spot = candidate;
                break;
            }
            tried.push(candidate);
            console.log(`⚠️ [分類佇列] ${placeError}，換一塊空地`);
        }
        if (!spot) return placeError || `BOT 旁邊 3 格內沒有空地可以放界伏盒拆開（${posText(bot.entity.position.floored())}）`;
        const placed = bot.blockAt(spot);

        let moved = 0;
        try {
            const window = await withTimeout(bot.openContainer(placed), SORT_TIMING.openTimeoutMs, '界伏盒打不開');
            await sleep(SORT_TIMING.afterOpenMs);
            try {
                for (let slot = 0; slot < SHULKER_SLOTS; slot++) {
                    // 留一格給等一下撿回來的界伏盒
                    if (!window.slots[slot] || windowFree(window) <= SORT_TIMING.workSlots + 1 || !ctx.isActive()) continue;
                    await shiftClick(bot, slot);
                    moved += 1;
                }
            } finally {
                window.close();
            }
        } catch (err) {
            console.log(`⚠️ [分類佇列] 開界伏盒拿東西失敗：${errorMessage(err)}`);
        }
        await sleep(SORT_TIMING.clickPauseMs);

        const failed = await breakAndCollectShulker(ctx, spot);
        if (failed) {
            ctx.alert(`⚠️ 拆開的界伏盒${failed}，請去看一下`);
            return `界伏盒${failed}`;
        }
        console.log(`📤 [分類佇列] 拆開一個界伏盒，拿出 ${moved} 疊`);
        if (moved === 0) return null; // 背包不夠，下一輪分類完再拆
    }
}

/** 身上要分類的物品名稱，數量多的先（最佔背包）。 */
function sortableNames(bot) {
    const totals = new Map();
    for (const it of items(bot).filter(isSortable)) totals.set(it.name, (totals.get(it.name) || 0) + it.count);
    // 只裝一種物品的界伏盒（佇列區搬來的）：整盒放進那種物品的箱子
    for (const it of items(bot)) {
        const name = packedName(it);
        if (name) totals.set(name, (totals.get(name) || 0) + shulkerContents(it).reduce((n, e) => n + e.count, 0));
    }
    const names = [...totals.keys()].sort((a, b) => totals.get(b) - totals.get(a));
    console.log(`📦 [分類] 要分類 ${names.length} 種：${names.map((n) => `${zhName(n)}×${totals.get(n)}`).join('、')}`);
    return names;
}

/** 一種一種分類；停下來回傳原因，不然回傳 null。 */
async function sortNames(ctx, names) {
    for (const name of names) {
        const via = items(ctx.bot).filter((it) => it.name === name && isViaItem(it));
        const viaBefore = viaCount(ctx.bot, name);
        const result = await sortOne(ctx, name);
        if (viaBefore > viaCount(ctx.bot, name)) {
            const entry = ctx.map.items[name];
            if (entry && !entry.mixed) {
                console.log(`🪧 [分類] ${zhName(name)} 的箱子混進了 ${[...new Set(via.map(viaLabel))].join('、')}，收尾時告示牌加註${MIXED_MARK}`);
                ctx.mixedPending = ctx.mixedPending || new Set();
                ctx.mixedPending.add(name);
            }
        }
        if (result.stop) return result.stop;
        if (result.skip) {
            console.log(`⏭️ [分類] ${result.skip}`);
            ctx.skipped.push(result.skip);
        }
    }
    return null;
}

/**
 * 照倉庫裡每個箱子正面的告示牌，把倉儲清單對齊遊戲裡的樣子（遊戲裡的告示牌為準，清單只是快取）：
 * 告示牌第二行是英文 ID（BOT 貼的「中文名 / 英文 ID / 自動分類」）。兩台電腦輪流掛機、各自加了新箱子也會對齊：
 *   清單沒有的箱子 → 加進清單；疊的層數變多 → 更新；同一格告示牌寫的是別的物品 → 照告示牌改；
 *   同一種物品有兩個箱子 → 留清單原本那個，另一格記成擋住（回報）；有箱子但看不懂告示牌、清單也沒有 → 記成擋住。
 * 只讀方塊、不走動（區塊沒載入的格子跳過）。直接改 data。
 * @returns {{count: number, added: string[], updated: string[], duplicates: string[], unknown: string[]}}
 */
function syncWithSigns(bot, s, data) {
    // scanned：格子裡看到幾個箱子、幾格不是箱子、幾格區塊沒載入（清單重建不起來時用來判斷是起點算錯還是太遠）
    const result = { count: 0, added: [], updated: [], duplicates: [], unknown: [], scanned: { chests: 0, other: 0, unloaded: 0 } };
    const owners = new Map(Object.entries(data.items).map(([name, entry]) => [entry.slot, name]));
    const block = (index) => { if (!data.blocked.includes(index)) data.blocked.push(index); };
    for (let index = 0; index < map.totalSlots(s); index++) {
        const base = map.slotBase(s, index);
        const chest = bot.blockAt(base);
        if (!chest) result.scanned.unloaded++;
        else if (chest.name !== 'chest') result.scanned.other++;
        else result.scanned.chests++;
        if (!chest || chest.name !== 'chest') continue;
        const words = getSignText(bot.blockAt(map.frontOf(s, base))).split(/\s+/).map((word) => word.trim()).filter(Boolean);
        const name = words.map((word) => word.toLowerCase()).find((word) => /^[a-z0-9_]+$/.test(word) && bot.registry.itemsByName[word]);
        // 中文名用告示牌第一行（沒裝遊戲、沒有中文名稱表的電腦也有）
        const zhOnSign = words.find((word) => word.toLowerCase() !== name && word !== '自動分類');
        const owner = owners.get(index);
        if (!name) {
            if (!owner) { // 清單有的話是告示牌掉了（收尾會補貼），不動
                result.unknown.push(`第 ${index} 格 ${posText(base)}`);
                block(index);
            }
            continue;
        }
        let layers = 1;
        while (layers < s.MAX_LAYERS && bot.blockAt(base.offset(0, layers, 0)) && bot.blockAt(base.offset(0, layers, 0)).name === 'chest') layers++;
        if (owner === name) {
            if (layers > (data.items[name].layers || 1)) {
                data.items[name].layers = layers;
                result.updated.push(`${data.items[name].zh || zhName(name)} 疊到 ${layers} 層`);
            }
            continue;
        }
        if (owner) { // 這格告示牌寫的是別的物品：照告示牌
            result.updated.push(`第 ${index} 格 ${data.items[owner].zh || zhName(owner)} → ${zhOnSign || zhName(name)}`);
            delete data.items[owner];
        }
        if (data.items[name] && data.items[name].slot !== index) {
            result.duplicates.push(`${data.items[name].zh || zhName(name)} 有兩個箱子：第 ${data.items[name].slot} 格和第 ${index} 格 ${posText(base)}（用前一個，後一個先不放東西）`);
            block(index);
            continue;
        }
        const partner = bot.blockAt(partnerOf(s, base));
        const double = Boolean(partner && partner.name === 'chest' && !doubleProblem(bot, base, partnerOf(s, base)));
        data.items[name] = { slot: index, pos: [base.x, base.y, base.z], layers, partial: false, double, zh: zhName(name) !== name ? zhName(name) : (zhOnSign || name) };
        if (words.includes(MIXED_MARK)) data.items[name].mixed = true;
        data.blocked = data.blocked.filter((i) => i !== index);
        result.added.push(data.items[name].zh);
        result.count++;
    }
    return result;
}

/** 掃格子的結果寫成一句話。 */
function scanText({ chests, other, unloaded }) {
    const hint = chests === 0 && other > 0 ? '，格子上一個箱子都沒有，L 型算出來的起點或方向可能跟箱子對不上'
        : unloaded > 0 ? '，有些格子太遠還沒載入，靠近一點再 sortcheck' : '';
    return `格子上有 ${chests} 個箱子、${other} 格不是箱子、${unloaded} 格區塊沒載入${hint}`;
}

/** 換一台電腦（清單是空的）時照告示牌重建：就是 syncWithSigns。 */
const rebuildFromSigns = syncWithSigns;

let autoSetupTried = false;

/**
 * 這台電腦還沒有倉庫設定（例如換一台電腦、沒有 storage-map.json）：自動跑一次 sortsetup，每次開機最多試一次。
 * config 的 SORT.AUTO_SETUP 寫 false 就不試。回傳現在能不能用分類倉儲。
 */
async function autoSetup(bot, isActive) {
    if (sortEnabled()) return true;
    if (autoSetupTried || configSettings().AUTO_SETUP === false) return false;
    autoSetupTried = true;
    console.log('🔍 [分類設定] 這台電腦還沒有倉庫設定，自動 sortsetup 一次');
    const text = await setupFromCorner(bot, isActive);
    console.log(`📐 [分類設定] ${text}`);
    return sortEnabled();
}

// ── 懶人設定：L 型 ───────────────────────────────────────────────

/**
 * sortsetup：傳送到倉儲區 → 找 CORNER_BLOCK 排的 L 型 → 算格子起點、方向、一排幾個、幾排 → 記進倉儲清單。
 * @param {{perRow?: number, rows?: number}} [limit] 主人指定的上限（倉庫只想用一部分）
 * @returns {Promise<string>} 回覆主人的說明
 */
async function setupFromCorner(bot, isActive, limit = {}) {
    const base = configSettings();
    if (Array.isArray(base.ORIGIN)) return '❌ config 已經手動填了 SORT.ORIGIN，L 型不會用。要用 L 型請把 config.local.js 的 SORT.ORIGIN 拿掉再 sortsetup';
    const blockInfo = bot.registry.blocksByName[base.CORNER_BLOCK];
    if (!blockInfo) return `❌ config 的 SORT.CORNER_BLOCK 不是方塊 ID：${base.CORNER_BLOCK}`;
    const file = map.mapPath(base);
    let data;
    try {
        data = map.loadMap(file);
    } catch (err) {
        return `❌ ${errorMessage(err)}`;
    }

    const shard = await ensureShard(bot, base.SHARD, isActive, { label: '分類設定' });
    if (!shard.ok) return shard.reason === 'cancelled' ? '已停止' : `❌ ${shard.reason}`;

    console.log(`🌀 [分類設定] 到地下倉儲區找 L 型：${base.COMMAND}`);
    bot.chat(base.COMMAND);
    await sleep(base.WAIT * 1000);
    if (!isActive()) return '已停止';

    const positions = bot.findBlocks({ matching: blockInfo.id, maxDistance: corner.CORNER_CONFIG.searchDistance, count: corner.CORNER_CONFIG.searchCount });
    const result = corner.layoutFromCorner(bot, positions, base, limit);
    const name = zhName(base.CORNER_BLOCK);
    if (result.problem) return `❌ ${result.problem}。請在倉庫角落用${name}排一個 L（長邊＝一排箱子延伸的方向，短邊＝一排一排往後的方向），站在附近再私訊 sortsetup`;

    const merged = { ...base, ...result.layout };
    const problem = map.layoutProblem(merged);
    if (problem) return `❌ ${problem}`;
    const old = data.layout;
    const same = old && ['ORIGIN', 'FACING', 'ROW_DIR', 'NEXT_ROW_DIR'].every((key) => JSON.stringify(old[key]) === JSON.stringify(result.layout[key]));
    const stored = Object.keys(data.items).length;
    if (stored > 0 && !same) {
        return `❌ 倉儲清單已經有 ${stored} 種物品，換起點或方向格子會對不上。要重來請刪掉 ${base.MAP_FILE}（和已經放的箱子）再 sortsetup。這次量到的：${result.info}`;
    }
    const shardNow = currentShard(bot);
    data.layout = { ...result.layout, ...(shardNow ? { SHARD: shardNow } : {}), from: 'sortsetup', at: new Date().toISOString() };
    // 清單是空的（例如換一台電腦、沒有這台的 storage-map.json）：照每個箱子正面的告示牌重建
    let rebuilt = null;
    if (stored === 0) {
        rebuilt = rebuildFromSigns(bot, { ...base, ...data.layout }, data);
        if (rebuilt.count > 0) console.log(`📐 [分類設定] 照告示牌重建倉儲清單：${rebuilt.count} 種${rebuilt.unknown.length ? `；看不懂告示牌的箱子：${rebuilt.unknown.join('、')}` : ''}`);
    }
    try {
        map.saveMap(file, data);
    } catch (err) {
        return `❌ 寫倉儲清單失敗：${errorMessage(err)}`;
    }
    console.log(`📐 [分類設定] ${result.info}`);
    const rebuiltText = rebuilt && rebuilt.count > 0
        ? `；照告示牌找回 ${rebuilt.count} 種物品的箱子${rebuilt.unknown.length ? `（${rebuilt.unknown.length} 個箱子看不懂告示牌，先跳過那幾格）` : ''}${rebuilt.duplicates.length ? `；${rebuilt.duplicates.join('；')}` : ''}`
        : rebuilt ? `；照告示牌沒找回任何物品（${scanText(rebuilt.scanned)}）` : '';
    if (rebuilt && rebuilt.count === 0) console.log(`🔍 [分類設定] 照告示牌重建不到東西：${scanText(rebuilt.scanned)}；起點 ${JSON.stringify(data.layout.ORIGIN)} 面向 ${data.layout.FACING}、一排往 ${data.layout.ROW_DIR}、下一排往 ${data.layout.NEXT_ROW_DIR}`);
    return `✅ 分類倉儲設定好了：${result.info}${shardNow ? `，倉庫在 ${shardNow} 分流` : ''}${rebuiltText}。之後存倉就會自動分類${stored > 0 ? `（清單原有的 ${stored} 種照舊）` : ''}`;
}

module.exports = {
    placeItem, setupFromCorner, partnerOf, useDouble, doubleProblem, sortInventory, sortQueue, sortCheck, straySigns, unblockSlots, slotProblem, rebuildFromSigns, syncWithSigns, autoSetup, packedName, isMixedShulker, openSpot, withDenial, sortEnabled, settings, isJunk, isSortable, supplyKind, slotUsable, shulkerSpot,
    putIntoQueue, woodNeed, woodNames, batchSize, placeSign, isBlankSign, markMixedSigns, pickStash, drainStash, takeFromStorage, craftFromStorage, identifyContents, itemsDelta, stackCandidates, stackUnstackables, breakAndCollectShulker, pickUp, missingSigns, placeShulker, planStep, supplyFromWood, returnSupplies, takeItemHere, storedItemNames, deps, SORT_DEFAULTS, SORT_TIMING };
