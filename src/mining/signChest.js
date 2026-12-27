// 告示牌箱子：依告示牌文字找到相鄰箱子，安全地走過去並打開。storage 與 supplies 共用。
const { goals } = require('mineflayer-pathfinder');
const { SIGN_OWNER } = require('../../config');
const { sleep, withTimeout, waitForCondition, haltBot, errorMessage } = require('../core/utils');
const { logWindow } = require('../core/windowText');

const SIGN_CHEST_CONFIG = {
    signSearchDistance: 16,
    // 要夠多：findBlocks 一圈一圈（16×16×16 一區）往外找，找到這麼多塊就停在那一圈。
    // 以前寫 20：飼料箱在 BOT 斜對角那區，正下方的分類倉儲告示牌一多，還沒找到斜對角就停了（實測找不到「釣竿飼料區」）
    signSearchCount: 1024,
    // 只印 LOG 不改行為：用到比 BOT 腳低超過這麼多格的告示牌（多半在樓下，走不到）就提醒
    farBelowWarnBlocks: 5,
    navigationTimeoutMs: 15000,
    // 開箱後先等一下再點擊；太快點擊可能被伺服器忽略，物品不會真的移動
    afterOpenWaitMs: 500,
    // 公共箱子有時會先跳出「是否同意規章」的畫面：點同意後等這麼久看伺服器有沒有自己打開箱子
    rulesAcceptWaitMs: 2000,
    rulesClickTimeoutMs: 1500,
    rulesMaxRounds: 2
};

// 規章畫面上「同意」按鈕的樣子：綠色旗幟
const AGREE_BUTTON_ITEMS = new Set(['green_banner', 'lime_banner']);

// 箱子操作的驗證重試：伺服器可能忽略點擊而不回報錯誤，所以操作後要確認背包真的變了
const CHEST_RETRY_CONFIG = {
    maxAttempts: 3,
    settleMs: 300,         // 關箱後先等伺服器送來修正，避免讀到本地的樂觀狀態
    verifyTimeoutMs: 2000  // 等背包符合預期的最長時間
};

const CHEST_BLOCK_NAMES = new Set(['chest', 'trapped_chest']);

/**
 * 讀取告示牌正反面文字。
 * @param {any} block
 * @returns {string}
 */
function getSignText(block) {
    if (!block) {
        return '';
    }
    if (typeof block.getSignText === 'function') {
        return block.getSignText().filter(Boolean).join(' ');
    }
    return block.signText || '';
}

function findAdjacentChest(bot, pos) {
    const neighbours = [
        pos.offset(1, 0, 0), pos.offset(-1, 0, 0),
        pos.offset(0, 1, 0), pos.offset(0, -1, 0),
        pos.offset(0, 0, 1), pos.offset(0, 0, -1)
    ];
    for (const neighbour of neighbours) {
        const block = bot.blockAt(neighbour);
        if (block && CHEST_BLOCK_NAMES.has(block.name)) {
            return block;
        }
    }
    return null;
}

/**
 * 在附近尋找寫有擁有者與關鍵字的告示牌，回傳它旁邊的箱子。
 * @param {import('mineflayer').Bot} bot
 * @param {string} keyword
 * @param {{requireOwner?: boolean}} [options] requireOwner：false 時告示牌只要有關鍵字就算（合成區的材料箱用）
 * @returns {{chest: any|null, reason?: string}}
 */
/** 找到的告示牌比 BOT 腳低超過 farBelowWarnBlocks 格：印 LOG 提醒（可能在樓下走不到），行為照舊。 */
function warnIfFarBelow(bot, pos, keyword) {
    const feet = bot.entity && bot.entity.position;
    if (!feet) return;
    const below = Math.floor(feet.y) - pos.y;
    if (below <= SIGN_CHEST_CONFIG.farBelowWarnBlocks) return;
    console.log(`⚠️ [告示牌] 「${keyword}」告示牌 ${pos} 比 BOT 腳下低 ${below} 格（BOT 在 (${Math.floor(feet.x)}, ${Math.floor(feet.y)}, ${Math.floor(feet.z)})），可能在樓下走不到，照樣使用；如果拿錯箱子請看這裡`);
}

// 每個關鍵字上次找到的告示牌座標：找不到時拿來對照，看是不是 BOT 沒站在平常的位置
const lastFoundSigns = new Map();

/**
 * 附近所有寫著（擁有者＋）keyword 的告示牌旁邊的箱子，近的在前（倉儲區可以有好幾個箱子）。
 * @returns {any[]} 箱子方塊
 */
function findSignChests(bot, keyword, { requireOwner = true } = {}) {
    const signIds = bot.registry.blocksArray.filter((block) => block.name.includes('sign')).map((block) => block.id);
    const signPositions = bot.findBlocks({ matching: signIds, maxDistance: SIGN_CHEST_CONFIG.signSearchDistance, count: SIGN_CHEST_CONFIG.signSearchCount });
    const chests = new Map();
    for (const pos of signPositions) {
        const text = getSignText(bot.blockAt(pos));
        if ((requireOwner && !text.includes(SIGN_OWNER)) || !text.includes(keyword)) continue;
        const chest = findAdjacentChest(bot, pos);
        if (chest) {
            chests.set(chest.position.toString(), chest);
            warnIfFarBelow(bot, pos, keyword);
        }
    }
    const here = bot.entity.position;
    return [...chests.values()].sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here));
}

function findSignChest(bot, keyword, { requireOwner = true } = {}) {
    const signIds = bot.registry.blocksArray
        .filter((block) => block.name.includes('sign'))
        .map((block) => block.id);

    const signPositions = bot.findBlocks({
        matching: signIds,
        maxDistance: SIGN_CHEST_CONFIG.signSearchDistance,
        count: SIGN_CHEST_CONFIG.signSearchCount
    });

    let matchedSign = false;
    for (const pos of signPositions) {
        const text = getSignText(bot.blockAt(pos));
        if ((requireOwner && !text.includes(SIGN_OWNER)) || !text.includes(keyword)) {
            continue;
        }

        matchedSign = true;
        const chest = findAdjacentChest(bot, pos);
        if (chest) {
            console.log(`🎯 [告示牌] 找到「${keyword}」箱子，告示牌座標: ${pos}`);
            warnIfFarBelow(bot, pos, keyword);
            lastFoundSigns.set(keyword, pos.clone ? pos.clone() : pos);
            return { chest };
        }
    }

    let reason = matchedSign
        ? `找到「${keyword}」告示牌，但旁邊沒有箱子`
        : `附近找不到「${requireOwner ? `${SIGN_OWNER} ` : ''}${keyword}」告示牌`;
    if (!matchedSign) reason += describeWhereAmI(bot, keyword);
    return { chest: null, reason };
}

/** 找不到告示牌時附上 BOT 的位置；以前找到過就算一下距離，超過搜尋範圍代表 BOT 沒站在平常的位置。 */
function describeWhereAmI(bot, keyword) {
    const position = bot.entity && bot.entity.position;
    if (!position) return '';
    const here = `(${Math.floor(position.x)}, ${Math.floor(position.y)}, ${Math.floor(position.z)})`;
    const last = lastFoundSigns.get(keyword);
    if (!last || typeof position.distanceTo !== 'function') return `（BOT 在 ${here}）`;
    const distance = Math.round(position.distanceTo(last));
    const far = distance > SIGN_CHEST_CONFIG.signSearchDistance
        ? `，超過搜尋範圍 ${SIGN_CHEST_CONFIG.signSearchDistance} 格：BOT 可能沒傳送到平常的位置（高度差 ${Math.round(last.y - position.y)} 格，掉下去了？）`
        : '';
    return `（BOT 在 ${here}，上次找到的告示牌在 (${last.x}, ${last.y}, ${last.z})，相距 ${distance} 格${far}）`;
}

/**
 * 走到箱子可互動的距離後開箱。尋路期間禁止挖掘與放置方塊，避免破壞基地。
 * 尋路失敗仍會直接嘗試開箱一次。
 * @param {import('mineflayer').Bot} bot
 * @param {any} chestBlock
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<any|null>} 開啟的箱子視窗，失敗或取消時為 null
 */
async function openChestNearby(bot, chestBlock, isCancelled = () => false, { navigate = true } = {}) {
    if (navigate) await walkToChest(bot, chestBlock, isCancelled);
    if (isCancelled()) {
        return null;
    }
    return openChestHere(bot, chestBlock, isCancelled);
}

/** 走到看得到箱子、手搆得到的地方（走不到就算了，照樣試著開）。 */
async function walkToChest(bot, chestBlock, isCancelled) {
    const movements = bot.pathfinder.movements;
    const saved = movements && {
        canDig: movements.canDig,
        allow1by1towers: movements.allow1by1towers,
        scafoldingBlocks: movements.scafoldingBlocks
    };

    try {
        if (movements) {
            movements.canDig = false;
            movements.allow1by1towers = false;
            movements.scafoldingBlocks = [];
        }
        haltBot(bot);
        const goal = new goals.GoalLookAtBlock(chestBlock.position, bot.world);
        // 開了瞬移（config 的 BLINK）：平的直線段先瞬移，剩下的照常走
        const { blinkTravel } = require('../core/blink'); // 用到才載入，避免載入順序繞圈
        const blink = await blinkTravel(bot, goal, { movements, isActive: () => !isCancelled(), label: '開箱瞬移' });
        if (!blink.arrived && !isCancelled()) {
            await withTimeout(bot.pathfinder.goto(goal), SIGN_CHEST_CONFIG.navigationTimeoutMs, 'NavigationTimeout');
        }
    } catch (err) {
        if (isCancelled()) {
            return null;
        }
        console.log(`⚠️ [告示牌] 走向箱子失敗，直接嘗試開箱：${errorMessage(err)}`);
    } finally {
        haltBot(bot);
        if (movements) {
            Object.assign(movements, saved);
        }
    }
}

/** 站在原地開箱子（跳出規章畫面會自動點同意）。 */
async function openChestHere(bot, chestBlock, isCancelled) {
    try {
        let chest = await bot.openChest(chestBlock);
        await sleep(SIGN_CHEST_CONFIG.afterOpenWaitMs);
        for (let round = 1; findAgreeButton(chest) && round <= SIGN_CHEST_CONFIG.rulesMaxRounds; round++) {
            if (isCancelled()) {
                chest.close();
                return null;
            }
            await acceptRules(bot, chest);
            // 同意後重新開一次箱子（伺服器自己打開的視窗沒有 withdraw/deposit，乾脆關掉重開）
            chest = await bot.openChest(chestBlock);
            await sleep(SIGN_CHEST_CONFIG.afterOpenWaitMs);
        }
        if (findAgreeButton(chest)) {
            chest.close();
            console.log('❌ [告示牌] 點了同意規章，但打開箱子還是一直跳出規章畫面');
            return null;
        }
        return chest;
    } catch (err) {
        console.log(`❌ [告示牌] 無法開啟箱子：${errorMessage(err)}`);
        return null;
    }
}

/**
 * 視窗是「是否同意規章」的畫面就回傳同意按鈕（綠色旗幟）那一格，不是就回傳 null。
 * 只看視窗上半部，玩家背包裡的旗幟不算。
 * @returns {any|null}
 */
function findAgreeButton(window) {
    if (!window || !Array.isArray(window.slots) || typeof window.inventoryStart !== 'number') {
        return null;
    }
    return window.slots.slice(0, window.inventoryStart).find((item) => item && AGREE_BUTTON_ITEMS.has(item.name)) || null;
}

/** 在規章畫面點同意（綠色旗幟），再把畫面關掉。 */
async function acceptRules(bot, window) {
    const button = findAgreeButton(window);
    logWindow(bot, window, '告示牌');
    console.log(`📜 [告示牌] 開箱跳出規章畫面，點同意（槽 ${button.slot} 的 ${button.name}）`);
    const reopened = new Promise((resolve) => {
        const onOpen = (next) => resolve(next);
        bot.once('windowOpen', onOpen);
        setTimeout(() => {
            bot.removeListener('windowOpen', onOpen);
            resolve(null);
        }, SIGN_CHEST_CONFIG.rulesAcceptWaitMs);
    });
    try {
        await Promise.race([bot.clickWindow(button.slot, 0, 0), sleep(SIGN_CHEST_CONFIG.rulesClickTimeoutMs)]);
    } catch (err) {
        console.log(`⚠️ [告示牌] 點同意時發生錯誤：${errorMessage(err)}`);
    }
    await reopened;
    if (bot.currentWindow) {
        bot.closeWindow(bot.currentWindow);
    }
}

/**
 * 開箱 → 執行操作 → 關箱 → 驗證背包，驗證不過就重新開箱再做一次。
 * @param {import('mineflayer').Bot} bot
 * @param {any} chestBlock
 * @param {{
 *   label: string,
 *   isCancelled?: () => boolean,
 *   work: (chest: any, attempt: number) => Promise<string|void>,
 *   isDone: () => boolean,
 *   navigate?: boolean
 * }} options
 *   navigate：false 代表呼叫端已經站好了，開箱前不要再走（預設會先走到箱子旁邊）
 *   work 回傳字串代表無法靠重試解決（例如箱子沒貨），會立即停止並以該字串作為原因
 * @returns {Promise<{ok: boolean, reason?: 'cancelled'|'open_failed'|'unverified'|string}>}
 */
async function runChestTransaction(bot, chestBlock, options) {
    const { label, work, isDone } = options;
    const isCancelled = options.isCancelled || (() => false);
    let reason = 'unverified';

    for (let attempt = 1; attempt <= CHEST_RETRY_CONFIG.maxAttempts; attempt++) {
        if (isCancelled()) {
            return { ok: false, reason: 'cancelled' };
        }

        const chest = await openChestNearby(bot, chestBlock, isCancelled, { navigate: options.navigate !== false });
        if (!chest) {
            reason = isCancelled() ? 'cancelled' : 'open_failed';
            continue;
        }

        let abortReason;
        try {
            abortReason = await work(chest, attempt);
        } catch (err) {
            // destination full：放不進去（存放時多半是箱子滿了，例如漏斗一直補貨的公共箱；拿取時是背包滿了）
            const fullHint = /destination full/i.test(errorMessage(err)) ? `（${label === '拿取' ? '可能是背包已滿' : '可能是箱子已滿'}）` : '';
            console.log(`⚠️ [${label}] 第 ${attempt} 次操作發生錯誤：${errorMessage(err)}${fullHint}`);
        } finally {
            chest.close();
        }

        if (abortReason) {
            return { ok: false, reason: abortReason };
        }

        await sleep(CHEST_RETRY_CONFIG.settleMs);
        if (await waitForCondition(isDone, CHEST_RETRY_CONFIG.verifyTimeoutMs, isCancelled)) {
            return { ok: true };
        }
        if (isCancelled()) {
            return { ok: false, reason: 'cancelled' };
        }

        reason = 'unverified';
        if (attempt < CHEST_RETRY_CONFIG.maxAttempts) {
            console.log(`🔁 [${label}] 第 ${attempt} 次驗證未通過，伺服器可能忽略了點擊，重新開箱再試...`);
        }
    }

    return { ok: false, reason };
}

module.exports = { SIGN_CHEST_CONFIG, CHEST_RETRY_CONFIG, getSignText, findSignChest, findSignChests, findAgreeButton, openChestNearby, runChestTransaction };
