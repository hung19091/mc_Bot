// 補給模組：缺少三件套時從「裝備區」告示牌旁的箱子拿取。
const { WARP_BASE_COMMAND, TELEPORT_WAIT_MS, SUPPLY_SIGN_KEYWORD } = require('../../config');
const { findSignChest, runChestTransaction } = require('./signChest');
const { SUPPLY_REQUIREMENTS, getItemCount, hasItem, hasRequiredSupplies, describeMissingSupplies } = require('../core/items');
const { sleep, notifyMaster } = require('../core/utils');
const { makeRoomByTossing } = require('./storage');

const SUPPLY_CONFIG = {
    actionPauseMs: 300,
    tossWarp: '/warp HIRO_QQX', // 背包滿了要丟雜物時先傳送到這裡丟，不弄亂基地
    backCommand: '/back',        // 丟完用這個回到傳送前的位置
    movedMinDistance: 16,        // 傳送後離原地超過這麼遠才算有傳送到
    backMaxDistance: 8,          // /back 後離原地超過這麼遠就當沒回來，改用回基地的 warp
    warpWaitMs: TELEPORT_WAIT_MS
};

/**
 * 從箱子拿取指定物品；箱子內同類物品分多疊時會合併計算。
 * @returns {Promise<number>} 實際要求拿取的數量
 */
async function withdrawFromChest(chest, matcher, wantedCount, label) {
    const stacks = chest.containerItems().filter((item) => matcher(item.name));
    if (stacks.length === 0) {
        console.log(`⚠️ [補給警告] 箱子裡沒有${label}了！`);
        return 0;
    }

    // 同一種物品（同 type）才能一次 withdraw，取數量最多的那種
    const totals = new Map();
    for (const item of stacks) {
        totals.set(item.type, (totals.get(item.type) || 0) + item.count);
    }
    const [type, available] = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
    const amount = Math.min(wantedCount, available);

    console.log(`📥 [補給] 從箱子拿取${label} x${amount}`);
    await chest.withdraw(type, null, amount);
    await sleep(SUPPLY_CONFIG.actionPauseMs);
    return amount;
}

/** 這次補給要幾格空位：缺的鏟子、鎬子各 1 格；牛排放不進現有的那疊就再 1 格。 */
function slotsNeededForSupplies(bot) {
    let slots = (hasItem(bot, 'shovel') ? 0 : 1) + (hasItem(bot, 'pickaxe') ? 0 : 1);
    const steaks = bot.inventory.items().filter((item) => item.name === 'cooked_beef');
    const room = steaks.reduce((sum, item) => sum + (item.stackSize || 64) - item.count, 0);
    const steakNeeded = SUPPLY_REQUIREMENTS.steakTargetCount - steaks.reduce((sum, item) => sum + item.count, 0);
    if (steakNeeded > room) slots += 1;
    return slots;
}

/**
 * 背包空格不夠拿補給：先傳送到 tossWarp，在那邊丟掉剛好夠的雜物，再 /back 回來。
 * /back 沒回到原處就用回基地的 warp。
 * @returns {Promise<string[]>} 丟了什麼
 */
async function tossJunkElsewhere(bot, slotsNeeded, isCancelled) {
    const start = bot.entity.position.clone();
    console.log(`🗑️ [補給] 背包空格不夠拿 ${slotsNeeded} 樣，先傳送去丟雜物：${SUPPLY_CONFIG.tossWarp}`);
    bot.chat(SUPPLY_CONFIG.tossWarp);
    await sleep(SUPPLY_CONFIG.warpWaitMs);
    if (isCancelled()) return [];
    const moved = bot.entity.position.distanceTo(start) > SUPPLY_CONFIG.movedMinDistance;
    if (!moved) console.log(`⚠️ [補給] ${SUPPLY_CONFIG.tossWarp} 好像沒傳送到，就在原地丟`);

    const tossed = await makeRoomByTossing(bot, slotsNeeded);
    console.log(tossed.length > 0 ? `🗑️ [補給] 丟掉：${tossed.join('、')}` : '⚠️ [補給] 身上沒有能丟的雜物');
    if (!moved || isCancelled()) return tossed;

    console.log(`🔙 [補給] 丟完回去：${SUPPLY_CONFIG.backCommand}`);
    bot.chat(SUPPLY_CONFIG.backCommand);
    await sleep(SUPPLY_CONFIG.warpWaitMs);
    if (!isCancelled() && bot.entity.position.distanceTo(start) > SUPPLY_CONFIG.backMaxDistance) {
        console.log(`⚠️ [補給] ${SUPPLY_CONFIG.backCommand} 沒回到原處，改用 ${WARP_BASE_COMMAND}`);
        bot.chat(WARP_BASE_COMMAND);
        await sleep(SUPPLY_CONFIG.warpWaitMs);
    }
    return tossed;
}

function summarizeChest(chest) {
    const count = (matcher) => chest.containerItems()
        .filter((item) => matcher(item.name))
        .reduce((sum, item) => sum + item.count, 0);
    return `鏟子 ${count((n) => n.includes('shovel'))}、十字鎬 ${count((n) => n.includes('pickaxe'))}、牛排 ${count((n) => n === 'cooked_beef')}`;
}

/**
 * 依缺少的項目從箱子拿取。箱子沒貨時回傳原因字串，讓重試流程直接停止。
 * @returns {Promise<string|undefined>}
 */
async function withdrawMissingSupplies(bot, chest, isCancelled) {
    console.log(`📦 [補給] 箱子內容：${summarizeChest(chest)}；背包空格 ${bot.inventory.emptySlotCount()}`);
    const outOfStock = [];

    if (!hasItem(bot, 'shovel')) {
        const taken = await withdrawFromChest(chest, (name) => name.includes('shovel'), 1, '鏟子');
        if (taken === 0) outOfStock.push('鏟子');
    }
    if (!isCancelled() && !hasItem(bot, 'pickaxe')) {
        const taken = await withdrawFromChest(chest, (name) => name.includes('pickaxe'), 1, '十字鎬');
        if (taken === 0) outOfStock.push('十字鎬');
    }
    const steakCount = getItemCount(bot, 'cooked_beef');
    const neededSteak = SUPPLY_REQUIREMENTS.steakTargetCount - steakCount;
    if (!isCancelled() && neededSteak > 0) {
        const taken = await withdrawFromChest(chest, (name) => name === 'cooked_beef', neededSteak, '牛排');
        if (taken === 0 && steakCount < SUPPLY_REQUIREMENTS.steakMinToStart) outOfStock.push('牛排');
    }

    if (outOfStock.length > 0) {
        return `裝備箱沒有${outOfStock.join('、')}了，請主人幫忙補貨`;
    }
    return undefined;
}

/**
 * 檢查三件套，有缺時前往裝備區補給。
 * @param {import('mineflayer').Bot} bot
 * @param {{isCancelled?: () => boolean, skipWarp?: boolean}} [options]
 *   skipWarp：已在基地時（例如剛存完倉）不必再傳送一次
 * @returns {Promise<boolean>} 是否已備齊物資
 */
async function checkAndSupply(bot, options = {}) {
    const isCancelled = options.isCancelled || (() => false);

    try {
        if (hasRequiredSupplies(bot)) {
            console.log('✅ [補給檢查] 物品齊全，準備出發！');
            return true;
        }

        console.log(`⚠️ [補給檢查] 缺少：${describeMissingSupplies(bot).join('、')}，準備前往裝備區補給...`);
        if (!options.skipWarp) {
            bot.chat(WARP_BASE_COMMAND);
            await sleep(TELEPORT_WAIT_MS);
        }
        if (isCancelled()) {
            return false;
        }

        // 背包滿了拿不到工具：先傳送到別處丟掉剛好夠用的雜物，再回來開箱
        const slotsNeeded = slotsNeededForSupplies(bot);
        if (bot.inventory.emptySlotCount() < slotsNeeded) {
            await tossJunkElsewhere(bot, slotsNeeded, isCancelled);
            if (isCancelled()) return false;
        }

        const { chest: chestBlock, reason } = findSignChest(bot, SUPPLY_SIGN_KEYWORD);
        if (!chestBlock) {
            console.log(`❌ [補給錯誤] ${reason}`);
            notifyMaster(bot, `❌ ${reason}！`);
            return false;
        }

        console.log('🚶 [補給] 正在走向補給箱子...');
        const result = await runChestTransaction(bot, chestBlock, {
            label: '補給',
            isCancelled,
            isDone: () => hasRequiredSupplies(bot),
            work: (chest) => withdrawMissingSupplies(bot, chest, isCancelled)
        });

        if (result.ok) {
            console.log('✅ [補給檢查] 補給完畢，準備出發！');
            return true;
        }
        if (result.reason === 'cancelled') {
            return false;
        }

        const message = {
            open_failed: '無法靠近或開啟補給箱',
            unverified: `重試後仍缺少：${describeMissingSupplies(bot).join('、')}，請檢查我的背包是否已滿`
        }[result.reason] || result.reason;
        console.log(`❌ [補給失敗] ${message}。安全停工。`);
        notifyMaster(bot, `❌ ${message}。`);
        return false;
    } catch (err) {
        console.error('❌ [補給模組異常]', err);
        return false;
    }
}

module.exports = { checkAndSupply, slotsNeededForSupplies, tossJunkElsewhere, SUPPLY_CONFIG };
