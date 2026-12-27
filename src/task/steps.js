// 依 tasks.js 的 steps 逐步執行：cmd、wait、goto、face、click、farm、harvest、dig、craft、craftCycle、bonemeal、attack、fish、breed、take、stay、store。
const farming = require('./farming');
const harvest = require('./harvest');
const dig = require('./dig');
const craft = require('./craft');
const bonemeal = require('./bonemeal');
const attack = require('./attack');
const fishing = require('./fishing');
const breeding = require('./breeding');
const stand = require('./stand');
const craftCycle = require('./craftCycle');
const { waitForCondition } = require('../core/utils');
const { windowTitle, listWindowItems, logWindow } = require('../core/windowText');
const { TASK_CONFIG, pause, positionText, readTask } = require('./shared');
const { goToBlock, face } = require('./movement');
const { takeFromChest } = require('./borrow');
const { storeAtBase } = require('./store');

/** 停掉所有背景工作（定點採收、範圍採收、破壞方塊、原地合成、合成循環、骨粉催熟、定點擊殺、釣魚、繁殖）。 */
function stopWorkers() {
    farming.stopFarmingLoop();
    harvest.stopHarvestLoop();
    dig.stopDigLoop();
    craft.stopCraftLoop();
    craftCycle.stopCraftCycle();
    bonemeal.stopBonemealLoop();
    attack.stopAttackLoop();
    fishing.stopFishingLoop();
    breeding.stopBreedingLoop();
    stand.stopStandLoop();
}

/**
 * @param {object[]} steps
 * @param {() => boolean} isActive
 * @param {{chest: number[], names: string[], warp: string|null}[]} [borrowed] take 步驟借來的東西記在這裡，任務結束後歸還
 * @param {{test?: boolean}} [options] test：試跑（沒有真的接任務），take 的 count: 'task' 一律拿 TEST_TASK_COUNT 個
 */
async function runSteps(bot, steps, isActive, borrowed = [], options = {}) {
    // 指令可能跳出選單視窗，整個印出來，方便設定 click 步驟
    const onWindowOpen = (window) => logWindow(bot, window, '任務步驟');
    bot.on('windowOpen', onWindowOpen);
    try {
        await runStepList(bot, steps, isActive, borrowed, options);
    } finally {
        bot.removeListener('windowOpen', onWindowOpen);
    }
}

async function runStepList(bot, steps, isActive, borrowed, { test = false } = {}) {
    let standAt = null;
    let faced = false; // 有用 face 指定過方向，釣魚就不自動找水面
    let lastCmd = null; // 最近一次送出的指令（通常是 /warp），take 歸還時用來傳送回箱子
    for (const step of steps) {
        if (!isActive()) return;

        if (step.store) {
            // 先回基地把身上雜物存倉（工具會留著），騰出背包空間
            await storeAtBase(bot, isActive);
        } else if (step.cmd) {
            console.log(`💬 [任務步驟] 送出：${step.cmd}（目前在 ${positionText(bot)}）`);
            bot.chat(step.cmd);
            lastCmd = step.cmd;
        } else if (step.stay) {
            // goto 加上「站著不動直到任務結束」：被推開會踏回來並轉回原本的方向
            await goToBlock(bot, step.stay, isActive);
            standAt = step.stay;
            if (step.face) await face(bot, step.face);
            faced = Boolean(step.face);
            stand.startStandLoop(bot, { standAt: step.stay, faceTo: step.face ?? null });
        } else if (step.goto) {
            await goToBlock(bot, step.goto, isActive);
            standAt = step.goto;
            if (step.face) await face(bot, step.face);
            faced = Boolean(step.face);
        } else if (step.face) {
            await face(bot, step.face);
            faced = true;
        } else if (step.click !== undefined) {
            await clickWindowItem(bot, step.click, isActive);
        } else if (step.farm) {
            if (!farming.startFarmingLoop(bot, step.farm, { at: step.at, standAt })) {
                throw new Error(`farm 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.harvest) {
            const options = { blocks: step.harvest, radius: step.radius, mature: step.mature, notOn: step.notOn, fixed: step.fixed,
                rightClick: step.rightClick, tool: step.tool };
            if (!harvest.startHarvestLoop(bot, options)) {
                throw new Error(`harvest 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.dig) {
            const options = { blocks: step.dig, radius: step.radius, maxDepth: step.maxDepth, craft: step.craft, rtp: step.rtp };
            if (!dig.startDigLoop(bot, options)) {
                throw new Error(`dig 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.craft) {
            // 單獨的 craft：原地等素材、夠了就合成（和 dig 一起寫時由 dig 邊挖邊合成）
            if (!craft.startCraftLoop(bot, { item: step.craft, whenFull: step.whenFull, away: step.away, back: step.back })) {
                throw new Error(`craft 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.bonemeal) {
            // 骨粉用完時先回 take 拿過骨粉的箱子補，再找附近其他箱子
            const supplyChests = borrowed.filter((r) => r.chest && r.names.includes('bone_meal')).map((r) => r.chest);
            if (!bonemeal.startBonemealLoop(bot, { blocks: step.bonemeal, standAt, supplyChests, borrowed, warp: lastCmd })) {
                throw new Error(`bonemeal 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.attack) {
            if (!attack.startAttackLoop(bot, { mobs: step.attack, radius: step.radius, standAt })) {
                throw new Error(`attack 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.craftCycle) {
            // 合成循環（例如紅石粉 → 紅石方塊 → 拆回紅石粉）：拿的材料記進 borrowed，任務結束放回材料箱
            const options = { item: step.craftCycle, from: step.from, sign: step.sign, stacks: step.stacks, shard: step.shard, station: step.station, borrowed };
            if (!craftCycle.startCraftCycle(bot, options)) throw new Error(`craftCycle 步驟設定錯誤：${JSON.stringify(step)}`);
        } else if (step.take) {
            let count = step.count;
            if (count === 'task') {
                // 試跑時側邊欄沒有這個任務，直接拿固定數量
                count = test ? TEST_TASK_COUNT : countForTask(bot, step.take, readTask(bot), step.per);
                if (test) console.log(`🧪 [試跑] take 的 count 寫 task，試跑直接拿 ${count} 個 ${step.take.join('、')}`);
            }
            // 身上的已經夠任務用了：不開箱，但一樣記下箱子，結束後把剩的還回去
            const record = await takeFromChest(bot, {
                names: step.take, chest: step.chest, sign: step.sign, count,
                first: step.first, optional: step.optional, skipIfHave: step.skipIfHave || count === 0, via: step.via, warp: lastCmd, craft: step.craft, fromStorage: step.fromStorage
            }, isActive);
            if (record) borrowed.push(record);
        } else if (step.fish) {
            fishing.startFishingLoop(bot, { standAt, autoAim: !faced });
        } else if (step.breed) {
            if (!breeding.startBreedingLoop(bot, { animals: step.breed, radius: step.radius, standAt, path: step.path })) {
                throw new Error(`breed 步驟設定錯誤：${JSON.stringify(step)}`);
            }
        } else if (step.wait === undefined) {
            throw new Error(`看不懂的步驟：${JSON.stringify(step)}`);
        }

        if (step.wait) await pause(step.wait * 1000, isActive);
        if (!isActive()) return;
        if (step.cmd) console.log(`📍 [任務步驟] 指令後位置：${positionText(bot)}`);
    }
}

const STACK_SIZE = 64;
const TEST_TASK_COUNT = 256; // 試跑時 count: 'task' 拿的數量

/**
 * take 的 count: 'task'：照側邊欄任務還差多少來拿（例如「合成物品時消耗 鵝卵石 0 / 256」就是 256），
 * 扣掉身上已經有的，再補成整組（多拿的任務結束會還回箱子）。身上已經夠了回傳 0。
 * per：任務每 1 個進度要用幾個（例如繁殖一胎餵 2 個小麥，再留失敗的備量寫 4），沒寫就是 1。
 * @returns {number}
 */
function countForTask(bot, names, info = readTask(bot), per = 1) {
    if (!info || info.progress == null || info.total == null) {
        throw new Error('take 的 count 寫 task，但讀不到側邊欄的任務進度（例如 0 / 256）');
    }
    const owned = bot.inventory.items().filter((item) => names.includes(item.name)).reduce((sum, item) => sum + item.count, 0);
    const remaining = info.total - info.progress;
    const want = Math.ceil(remaining * per);
    const wantText = per === 1 ? '' : `（每個 ${per} 個，要 ${want} 個）`;
    const need = want - owned;
    if (need <= 0) {
        console.log(`🎒 [拿取] 任務還差 ${remaining}${wantText}，身上已經有 ${owned} 個 ${names.join('、')}，不用拿`);
        return 0;
    }
    const count = Math.ceil(need / STACK_SIZE) * STACK_SIZE;
    console.log(`🎒 [拿取] 任務還差 ${remaining}${wantText}，身上有 ${owned}，拿 ${count} 個 ${names.join('、')}（補成整組，多的結束後還回去）`);
    return count;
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

module.exports = { runSteps, stopWorkers, countForTask };
