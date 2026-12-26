// 合成循環（craftCycle 步驟）：「合成物品時消耗 紅石粉」這種任務，材料合成後還能拆回來，就一直來回合成刷進度：
//   切分流 → 到合成區 → 從告示牌寫「紅石」的箱子拿 9 組紅石粉 → 點合成區的工作台合成 1 組紅石方塊（576 個紅石粉）
//   → 紅石方塊在背包拆回 9 組紅石粉 → 重複，直到任務系統叫停（任務完成）。
// 拿的紅石粉記進任務的借用紀錄：任務結束（抽獎發完）自動放回同一個箱子；中途停下身上剩的紅石方塊先拆回紅石粉再放（箱子只放紅石粉）。
// 紅石粉不夠一次合成：去地下倉儲拿（sortItems.takeFromStorage），再回合成區；連倉儲都沒有，就發出 GIVE_UP_EVENT，
// 任務模式寫一筆「卡住」記錄（logs/卡住/）並 /qskip 跳過任務。
const { sleep, errorMessage, haltBot } = require('../core/utils');
const { ensureShard } = require('../core/shard');
const { zhName } = require('../core/itemNames');
const { findSignChests, runChestTransaction } = require('../mining/signChest');
const { warpHome } = require('./home');

// 做不下去（材料哪裡都沒有、合成一直失敗）：對 bot 發出這個事件，任務模式寫卡住記錄並跳過任務
const GIVE_UP_EVENT = 'taskGiveUp';

const CYCLE_CONFIG = {
    failLimit: 3,          // 合成連續失敗幾次就放棄
    spareSlots: 2,         // 背包留幾格（拆回紅石粉、撿東西用）
    storageRetryMs: 5 * 60 * 1000, // 去過倉儲拿不到以後，這麼久內不再去（直接放棄）
    reportEveryMs: 30000
};

let generation = 0;
let running = false;

const countOf = (bot, name) => bot.inventory.items().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
const stackSizeOf = (bot, name) => (bot.registry.itemsByName[name] && bot.registry.itemsByName[name].stackSize) || 64;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{item: string, from: string, sign: string, stacks?: number, shard?: number, station?: string, borrowed?: object[]}} options
 *   item：合成的東西（redstone_block）；from：材料（redstone），拆 item 會拿回 from；sign：材料箱告示牌的字（紅石）；
 *   stacks：一次拿幾組材料（9 組 = 576 個 = 64 個紅石方塊）；shard：要在哪個分流；station：到合成區的指令（/homes craft）；
 *   borrowed：任務的借用紀錄（拿了哪個箱子的東西，任務結束放回去）
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startCraftCycle(bot, { item, from, sign, stacks = 9, shard = null, station = null, borrowed = [] }, deps = {}) {
    stopCraftCycle();
    if (!bot.registry.itemsByName[item] || !bot.registry.itemsByName[from] || !sign) {
        console.log(`❌ [合成循環] 設定有誤：item=${item}、from=${from}、sign=${sign}`);
        return false;
    }
    const myGeneration = ++generation;
    running = true;
    const isActive = () => running && generation === myGeneration && Boolean(bot.entity);
    console.log(`🔁 [合成循環] 開始：${zhName(from)} → ${zhName(item)} → 拆回${zhName(from)}，一次 ${stacks} 組，直到任務結束`);
    cycleLoop(bot, { item, from, sign, stacks, shard, station, borrowed }, isActive, deps)
        .catch((err) => console.error('❌ [合成循環] 意外結束：', errorMessage(err)))
        .finally(() => {
            if (generation === myGeneration) running = false;
        });
    return true;
}

function stopCraftCycle() {
    if (!running) return;
    running = false;
    generation += 1;
    console.log('🛑 [合成循環] 已停止。');
}

/** 到合成區：先確認分流，再送 station 指令（有寫的話）。 */
async function goToStation(bot, { shard, station }, isActive, deps) {
    if (shard) {
        const result = await (deps.ensureShard || ensureShard)(bot, shard, isActive, { label: '合成循環' });
        if (!result.ok) return result.reason;
    }
    if (station && isActive()) await (deps.warpHome || warpHome)(bot, isActive, { command: station, label: '到合成區', timing: { attempts: 2 } });
    return null;
}

/** 從告示牌寫著 sign 的箱子（近的先，不用寫擁有者）拿 name 最多 amount 個。回傳 { got, chest }（chest：有拿到的那個箱子座標）。 */
async function takeFromSignChest(bot, sign, name, amount, isActive) {
    const before = countOf(bot, name);
    for (const chestBlock of findSignChests(bot, sign, { requireOwner: false })) {
        if (!isActive() || countOf(bot, name) - before >= amount) break;
        const have = countOf(bot, name);
        await runChestTransaction(bot, chestBlock, {
            label: `合成循環拿${zhName(name)}`,
            isCancelled: () => !isActive(),
            isDone: () => true,
            work: async (chest) => {
                const stacks = chest.containerItems().filter((it) => it.name === name);
                const inChest = stacks.reduce((sum, it) => sum + it.count, 0);
                const take = Math.min(amount - (countOf(bot, name) - before), inChest);
                if (take <= 0) return undefined;
                console.log(`📥 [合成循環] 從「${sign}」箱子拿 ${zhName(name)} ×${take}（箱子裡有 ${inChest}）`);
                await chest.withdraw(stacks[0].type, null, take);
                return undefined;
            }
        });
        if (countOf(bot, name) > have) {
            const { x, y, z } = chestBlock.position;
            return { got: countOf(bot, name) - before, chest: [x, y, z] };
        }
    }
    return { got: countOf(bot, name) - before, chest: null };
}

/** 背包放得下幾個 name（空格扣掉預留，加上已經有的那幾疊還沒滿的部分）。 */
function roomFor(bot, name) {
    const size = stackSizeOf(bot, name);
    const partial = bot.inventory.items().filter((it) => it.name === name).reduce((sum, it) => sum + (size - it.count), 0);
    return Math.max(0, bot.inventory.emptySlotCount() - CYCLE_CONFIG.spareSlots) * size + partial;
}

async function cycleLoop(bot, options, isActive, deps) {
    const { item, from, sign, stacks, borrowed } = options;
    const make = deps.make || require('../make/makeItem');
    const { craftAll } = deps.harvest || require('./harvest');
    const takeFromStorage = deps.takeFromStorage || require('../sort/sortItems').takeFromStorage;
    const takeFromSign = deps.takeFromSignChest || takeFromSignChest;
    const signChests = deps.findSignChests || findSignChests;
    const giveUp = (reason) => {
        console.log(`🧊 [合成循環] 做不下去：${reason}`);
        bot.emit(GIVE_UP_EVENT, { reason });
        stopCraftCycle();
    };
    const perCraft = 9; // 一個紅石方塊要 9 個紅石粉（拆回來也是 9 個）
    const target = stacks * stackSizeOf(bot, from);
    let record = null; // 借用紀錄：拿過材料的箱子
    let fails = 0;
    let rounds = 0;
    let storageFailedAt = 0;

    const failed = await goToStation(bot, options, isActive, deps);
    if (failed) return giveUp(`到不了合成區：${failed}`);

    while (isActive()) {
        // 上次停在一半（身上還有方塊）：先拆回來
        if (countOf(bot, item) > 0) await craftAll(bot, from, { logLabel: '合成循環' });
        if (!isActive()) return;

        // 1. 補材料到 stacks 組（背包放得下的量）
        let have = countOf(bot, from);
        if (have < target) {
            const want = Math.min(target - have, roomFor(bot, from));
            if (want > 0) {
                const taken = await takeFromSign(bot, sign, from, want, isActive);
                if (!isActive()) return;
                if (taken.chest && !record) {
                    record = { chest: taken.chest, sign, names: [from], uncraft: { item, into: from }, warp: options.station || null };
                    borrowed.push(record); // 任務結束（抽獎發完）放回這個箱子
                }
            }
            have = countOf(bot, from);
        }

        // 2. 連一次都合不了：去地下倉儲拿，再回合成區；倉儲也沒有就放棄（寫卡住記錄、跳過任務）
        if (have < perCraft) {
            if (Date.now() - storageFailedAt < CYCLE_CONFIG.storageRetryMs) return giveUp(`合成區「${sign}」箱子和地下倉儲都沒有${zhName(from)}了`);
            console.log(`📦 [合成循環] ${zhName(from)}不夠（身上 ${have}、「${sign}」箱子也沒了），去地下倉儲拿`);
            haltBot(bot);
            const fetched = await takeFromStorage(bot, from, Math.min(target - have, roomFor(bot, from)), isActive);
            if (!isActive()) return;
            const back = await goToStation(bot, options, isActive, deps);
            if (back) return giveUp(`從倉儲回不了合成區：${back}`);
            if (!fetched.ok || countOf(bot, from) < perCraft) {
                storageFailedAt = Date.now();
                return giveUp(`合成區「${sign}」箱子和地下倉儲都沒有${zhName(from)}了（倉儲：${fetched.reason || '拿到的不夠'}）`);
            }
            if (!record) {
                // 倉儲拿來的也算借的：任務結束放進合成區的材料箱
                const [chestBlock] = signChests(bot, sign, { requireOwner: false });
                if (chestBlock) {
                    const { x, y, z } = chestBlock.position;
                    record = { chest: [x, y, z], sign, names: [from], uncraft: { item, into: from }, warp: options.station || null };
                    borrowed.push(record);
                }
            }
            continue;
        }

        // 3. 點合成區的工作台合成方塊，再在背包拆回材料
        const table = make.findStationTable(bot);
        if (!table) return giveUp('合成區附近沒有工作台');
        const blocksBefore = countOf(bot, item);
        await craftAll(bot, item, { logLabel: '合成循環', openTable: (b) => make.openStationTable(b, table), tableAvailable: () => true });
        if (!isActive()) return;
        const made = countOf(bot, item) - blocksBefore;
        if (made <= 0) {
            fails += 1;
            console.log(`⚠️ [合成循環] 合成${zhName(item)}沒成功（第 ${fails} 次）`);
            if (fails >= CYCLE_CONFIG.failLimit) return giveUp(`合成${zhName(item)}連續 ${fails} 次失敗`);
            await sleep(1000);
            continue;
        }
        await craftAll(bot, from, { logLabel: '合成循環' });
        if (!isActive()) return;
        fails = 0;
        rounds += 1;
        console.log(`🔁 [合成循環] 第 ${rounds} 輪：${zhName(from)} → ${zhName(item)}×${made} → 拆回（身上${zhName(from)} ${countOf(bot, from)}、${zhName(item)} ${countOf(bot, item)}）`);
    }
}

module.exports = { startCraftCycle, stopCraftCycle, GIVE_UP_EVENT, CYCLE_CONFIG, roomFor };
