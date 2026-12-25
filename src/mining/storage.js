// 存倉模組：把背包中非核心物資存進「倉儲區」告示牌旁的箱子。
const { STORAGE_SIGN_KEYWORD, WARP_BASE_COMMAND, TELEPORT_WAIT_MS, TOSS_WARP_COMMAND } = require('../../config');
const { findSignChest, findSignChests, runChestTransaction } = require('./signChest');
const { isProtectedItem, isInventoryFull, isKeepItem, TOSS_CONFIG } = require('../core/items');
const { sleep, errorMessage, notifyMaster } = require('../core/utils');

const STORAGE_CONFIG = {
    depositPauseMs: 200,
    clickWaitMs: 150,   // 移副手時每點一下最多等伺服器回應這麼久（這台伺服器有時不回，不能一直等）
    syncWaitMs: 2000
};

const OFFHAND_SLOT = 45;        // 背包視窗的左手（副手）格
const INVENTORY_SLOTS = [9, 45]; // 主背包＋快捷欄：9–44（不含 45）

const CHEST_FULL_REASON = '倉儲箱已滿';

function getStorableItems(bot) {
    return bot.inventory.items().filter((item) => !isProtectedItem(item.name) && !keepForSortQueue(item));
}

/**
 * 有分類倉儲時，裝了東西的界伏盒不存進基地倉儲區：留在身上，下次到地下倉儲區放進佇列區
 * （混裝界伏盒不該留在基地，主人還要手動搬去地下）。
 */
function keepForSortQueue(item) {
    const { isShulker, isEmptyShulker } = require('../sort/shulker');
    if (!isShulker(item.name) || isEmptyShulker(item)) return false;
    try {
        return require('../sort/sortItems').sortEnabled(); // 用到才載入（sortItems 也載入這個模組）
    } catch (err) {
        return false;
    }
}

/**
 * 左手拿著的東西（沒有就 null）。bot.inventory.items() 不含左手，箱子視窗也看不到左手；
 * 補給檢查、挑工具也都只看背包，所以左手一律清空，核心物資回到背包後存倉一樣會保留。
 */
function offhandItem(bot) {
    return bot.inventory.slots ? bot.inventory.slots[OFFHAND_SLOT] || null : null;
}

async function quickClick(bot, slot) {
    const clicking = bot.clickWindow(slot, 0, 0).catch(() => {});
    await Promise.race([clicking, sleep(STORAGE_CONFIG.clickWaitMs)]);
}

/**
 * 把左手的東西（不管是什麼）移到背包空格：要存的才存得到，核心物資也回到補給檢查、挑工具看得到的地方。
 * 背包沒空格就不動，回傳 false。
 * 不用 bot.unequip：它每點一下都等伺服器回應，這台伺服器有時不回會卡住。
 */
async function moveOffhandToInventory(bot) {
    const item = offhandItem(bot);
    if (!item) return true;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    const [start, end] = INVENTORY_SLOTS;
    const empty = bot.inventory.firstEmptySlotRange(start, end);
    if (empty == null) return false;
    console.log(`🤚 [儲存] 左手拿著 ${item.name} x${item.count}，先移到背包再存`);
    await quickClick(bot, OFFHAND_SLOT); // 拿起左手的東西
    await quickClick(bot, empty);        // 放到背包空格
    if (typeof bot._syncWindow === 'function') {
        await Promise.race([bot._syncWindow(bot.inventory).catch(() => {}), sleep(STORAGE_CONFIG.syncWaitMs)]);
    }
    return !offhandItem(bot);
}

/**
 * 存入所有非核心物資。一件都存不進去時回傳原因字串，讓重試流程直接停止。
 * @returns {Promise<string|undefined>}
 */
/** 箱子視窗裡箱子那部分還有沒有空格（不算玩家背包）。讀不到回傳 null。 */
function chestHasEmptySlot(chest) {
    if (!chest || !Array.isArray(chest.slots) || typeof chest.inventoryStart !== 'number') return null;
    return chest.slots.slice(0, chest.inventoryStart).some((slot) => !slot);
}

/**
 * 倉儲區全滿、背包也沒空位時：丟掉身上的雜物，只留必要物資與貴重物品（見 core/items.js 的 isKeepItem）。
 * @returns {Promise<{tossed: string[], kept: string[]}>}
 */
async function discardJunk(bot) {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    const tossed = new Map();
    const kept = new Set();
    for (const item of bot.inventory.items()) {
        if (isKeepItem(item)) {
            kept.add(item.name);
            continue;
        }
        try {
            await bot.tossStack(item);
            tossed.set(item.name, (tossed.get(item.name) || 0) + item.count);
            await sleep(TOSS_CONFIG.pauseMs);
        } catch (err) {
            console.log(`⚠️ [丟棄] 無法丟出 ${item.name}：${errorMessage(err)}`);
        }
    }
    await sleep(TOSS_CONFIG.settleMs);
    return { tossed: [...tossed].map(([name, count]) => `${name}×${count}`), kept: [...kept] };
}

const TOSS_AWAY_CONFIG = {
    pitch: 0.7,        // 往上斜丟（弧度，約 40 度），丟得最遠
    clearAhead: 3      // 這個方向前面幾格要是空的（不然丟出去撞牆彈回腳邊）
};

/** 朝 yaw 這個方向，前面 clearAhead 格（腳和頭的高度）都沒有實心方塊。 */
function isOpenDirection(bot, yaw) {
    if (typeof bot.blockAt !== 'function') return true;
    const pos = bot.entity.position;
    for (let step = 1; step <= TOSS_AWAY_CONFIG.clearAhead; step++) {
        const x = pos.x - Math.sin(yaw) * step;
        const z = pos.z - Math.cos(yaw) * step;
        for (const dy of [0, 1]) {
            const block = bot.blockAt(pos.offset(x - pos.x, dy, z - pos.z));
            if (block && block.boundingBox === 'block') return false;
        }
    }
    return true;
}

/**
 * 要丟東西時面向哪裡：背對 avoid（例如要走去的箱子），從正後方開始往兩邊找前面空曠的方向。
 * mineflayer 的 yaw：面向 (-sin(yaw), -cos(yaw))。
 */
function tossYaw(bot, avoid) {
    const pos = bot.entity.position;
    const away = avoid ? Math.atan2(-(pos.x - avoid.x), -(pos.z - avoid.z)) : bot.entity.yaw;
    for (const turn of [0, 1, -1, 2, -2, 3, -3]) {
        const yaw = away + turn * Math.PI / 4;
        if (isOpenDirection(bot, yaw)) return yaw;
    }
    return away;
}

/**
 * 背包空格不夠時，丟掉剛好夠空出 slotsNeeded 格的雜物（不留的東西，少的那疊先丟），不會全部丟光。
 * 背對 avoid、往空曠的方向斜上丟，丟完人走去 avoid 那邊，就不會又撿回來。
 * @returns {Promise<string[]>} 丟了什麼（例如 ['dirt×12']）
 */
async function makeRoomByTossing(bot, slotsNeeded, avoid = null, keepNames = []) {
    const missing = slotsNeeded - bot.inventory.emptySlotCount();
    if (missing <= 0) return [];
    const junk = bot.inventory.items()
        .filter((item) => !isKeepItem(item) && !keepNames.includes(item.name))
        .sort((a, b) => a.count - b.count)
        .slice(0, missing);
    if (junk.length === 0) return [];
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    await bot.look(tossYaw(bot, avoid), TOSS_AWAY_CONFIG.pitch, true);
    const tossed = [];
    for (const item of junk) {
        try {
            await bot.tossStack(item);
            tossed.push(`${item.name}×${item.count}`);
            await sleep(TOSS_CONFIG.pauseMs);
        } catch (err) {
            console.log(`⚠️ [丟棄] 無法丟出 ${item.name}：${errorMessage(err)}`);
        }
    }
    await sleep(TOSS_CONFIG.settleMs);
    return tossed;
}

// 背包滿了要丟雜物時：先傳送到別處丟，丟完 /back 回來（不弄亂基地、出料口，也不會又撿回來）
const TOSS_TRIP_CONFIG = {
    tossWarp: TOSS_WARP_COMMAND, // config 的 TOSS_WARP_COMMAND：丟雜物的地方
    backCommand: '/back',        // 丟完用這個回到傳送前的位置
    movedMinDistance: 16,        // 傳送後離原地超過這麼遠才算有傳送到
    backMaxDistance: 8,          // /back 後離原地超過這麼遠就當沒回來，改用回基地的 warp
    warpWaitMs: TELEPORT_WAIT_MS
};

/**
 * 傳送到 tossWarp 丟雜物，再 /back 回來；/back 沒回到原處就用回基地的 warp。
 * 補給、存倉（倉儲全滿）、原地合成（背包滿了又沒材料）共用。
 * @param {number} slotsNeeded 要空出幾格；Infinity 代表雜物全丟
 * @param {{label?: string, reason?: string, keepNames?: string[]}} [options]
 *   keepNames：這些也不丟（例如合成要用的材料）
 * @returns {Promise<string[]>} 丟了什麼
 */
async function tossJunkElsewhere(bot, slotsNeeded, isCancelled = () => false, { label = '丟棄', reason = '背包滿了', keepNames = [] } = {}) {
    const start = bot.entity.position.clone();
    console.log(`🗑️ [${label}] ${reason}，先傳送去丟雜物：${TOSS_TRIP_CONFIG.tossWarp}`);
    bot.chat(TOSS_TRIP_CONFIG.tossWarp);
    await sleep(TOSS_TRIP_CONFIG.warpWaitMs);
    if (isCancelled()) return [];
    const moved = bot.entity.position.distanceTo(start) > TOSS_TRIP_CONFIG.movedMinDistance;
    if (!moved) console.log(`⚠️ [${label}] ${TOSS_TRIP_CONFIG.tossWarp} 好像沒傳送到，就在原地丟`);

    const tossed = await makeRoomByTossing(bot, slotsNeeded, null, keepNames);
    console.log(tossed.length > 0 ? `🗑️ [${label}] 丟掉：${tossed.join('、')}` : `⚠️ [${label}] 身上沒有能丟的雜物`);
    if (!moved || isCancelled()) return tossed;

    console.log(`🔙 [${label}] 丟完回去：${TOSS_TRIP_CONFIG.backCommand}`);
    bot.chat(TOSS_TRIP_CONFIG.backCommand);
    await sleep(TOSS_TRIP_CONFIG.warpWaitMs);
    if (!isCancelled() && bot.entity.position.distanceTo(start) > TOSS_TRIP_CONFIG.backMaxDistance) {
        console.log(`⚠️ [${label}] ${TOSS_TRIP_CONFIG.backCommand} 沒回到原處，改用 ${WARP_BASE_COMMAND}`);
        bot.chat(WARP_BASE_COMMAND);
        await sleep(TOSS_TRIP_CONFIG.warpWaitMs);
    }
    return tossed;
}

async function depositStorableItems(chest, items, isCancelled) {
    let storedCount = 0;
    let failedCount = 0;

    for (const item of items) {
        if (isCancelled()) {
            return undefined;
        }
        try {
            await chest.deposit(item.type, null, item.count);
            storedCount += 1;
            console.log(`✅ [儲存] 存入: ${item.name} x${item.count}`);
            await sleep(STORAGE_CONFIG.depositPauseMs);
        } catch (depositErr) {
            failedCount += 1;
            console.log(`⚠️ [儲存] 無法存入 ${item.name}：${errorMessage(depositErr)}`);
        }
    }

    // 全部丟錯代表箱子沒空間，重試也沒用
    if (storedCount === 0 && failedCount > 0) {
        return CHEST_FULL_REASON;
    }
    return undefined;
}

/**
 * 依告示牌關鍵字找到箱子並存入非核心物資；存完會驗證背包，沒存進去就重試。
 * @param {import('mineflayer').Bot} bot
 * @param {string} [keyword]
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<boolean>} 存完後背包已不再是滿的才回傳 true
 */
async function storeAllItemsToSignChest(bot, keyword = STORAGE_SIGN_KEYWORD, isCancelled = () => false, offhandRetry = true) {
    try {
        // 左手一律清空：先移到背包（要存的照常存，核心物資留在背包）。背包滿了移不了，就先存一輪、空出位子再移再存
        const offhandMoved = await moveOffhandToInventory(bot);
        if (getStorableItems(bot).length === 0 && offhandMoved) {
            console.log('ℹ️ [儲存] 身上沒有需要存放的物品。');
            return true;
        }

        const { chest: chestBlock, reason } = findSignChest(bot, keyword);
        if (!chestBlock) {
            console.log(`❌ [儲存] ${reason}`);
            notifyMaster(bot, `❌ ${reason}！`);
            return false;
        }

        console.log('🚶 [儲存] 正在走向指定的箱子...');
        let chestRoom = null; // 最後一次存完時，箱子還有沒有空格
        const storeInto = (block) => runChestTransaction(bot, block, {
            label: '儲存',
            isCancelled,
            isDone: () => getStorableItems(bot).length === 0,
            work: async (chest) => {
                const reason = await depositStorableItems(chest, getStorableItems(bot), isCancelled);
                chestRoom = chestHasEmptySlot(chest);
                return reason;
            }
        });
        let result = await storeInto(chestBlock);
        // 倉儲區有好幾個箱子：這個滿了就換下一個，全部都滿了才算存不下
        const others = findSignChests(bot, keyword).filter((other) => !other.position.equals(chestBlock.position));
        for (const other of others) {
            if (result.ok || result.reason === 'cancelled' || chestRoom !== false || getStorableItems(bot).length === 0) break;
            console.log(`📦 [儲存] 這個倉儲箱滿了，換下一個 ${other.position}`);
            chestRoom = null;
            result = await storeInto(other);
        }

        if (result.reason === 'cancelled') {
            return false;
        }
        if (result.ok) {
            if (!offhandMoved && offhandRetry && offhandItem(bot)) {
                return storeAllItemsToSignChest(bot, keyword, isCancelled, false); // 背包空出來了，再處理左手
            }
            // 成功時不私訊主人，避免洗版
            console.log('🎉 [儲存] 身上物品已存入倉儲箱！');
            return true;
        }
        if (result.reason === 'open_failed') {
            notifyMaster(bot, '❌ 無法靠近或開啟儲物箱。');
            return false;
        }

        // 沒有全部存進去：只要背包不再是滿的，仍可繼續工作
        const leftover = getStorableItems(bot).length;
        if (chestRoom === false && isInventoryFull(bot)) {
            // 確定倉儲箱沒空格、背包也滿了（剩 2 格以內也算：之後拿個工作台就沒位子了）：
            // 傳送去別處丟掉雜物，只留必要物資與貴重物品，丟完回來
            const tossed = await tossJunkElsewhere(bot, Infinity, isCancelled, {
                label: '儲存', reason: `倉儲箱全滿、背包也滿了（剩 ${leftover} 疊沒存進去）`
            });
            const kept = [...new Set(bot.inventory.items().map((item) => item.name))];
            const text = `🗑️ 倉儲箱全滿、背包也滿了，已丟掉：${tossed.join('、') || '（沒丟成）'}；留著：${kept.join('、') || '無'}。請清倉儲箱！`;
            console.log(`🗑️ [儲存] ${text}`);
            notifyMaster(bot, text);
            return !isInventoryFull(bot);
        }
        if (isInventoryFull(bot)) {
            notifyMaster(bot, `❌ 存倉後背包仍是滿的（剩 ${leftover} 疊沒存進去），${CHEST_FULL_REASON === result.reason ? '倉儲箱已滿' : '請檢查倉儲箱'}！`);
            return false;
        }
        notifyMaster(bot, `⚠️ 還有 ${leftover} 疊物品沒存進去，倉儲箱可能快滿了。`);
        return true;
    } catch (err) {
        console.error('❌ [儲存錯誤]', err);
        notifyMaster(bot, '❌ 執行儲存時發生錯誤。');
        return false;
    }
}

module.exports = { storeAllItemsToSignChest, moveOffhandToInventory, discardJunk, chestHasEmptySlot, makeRoomByTossing, tossYaw, tossJunkElsewhere, TOSS_TRIP_CONFIG };
