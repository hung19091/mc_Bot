// 自動合成（私訊或控制台：make 中繼器 256）：傳送到合成站 → 從告示牌箱子拿剛好夠的材料 → 合成 → 放進成品箱，
// 一輪一輪做到數量（或材料用完）。合成本身沿用任務的那套（背包 2×2、隨身工作台 3×3，一批最多 64 份）。
//
// 為什麼要「拿剛好夠的量」：合成一批會把能放的材料都用掉。中繼器要先把紅石做成火把，
// 如果背包裡木棒比需要的多，就會多做火把、把中繼器要用的紅石吃掉。所以每輪開始先把多的木棒放回去，
// 再照「這輪要做幾個」補到剛好。
const config = require('../../config');
const { findSignChest, runChestTransaction, getSignText, SIGN_CHEST_CONFIG } = require('../mining/signChest');
const { craftAll } = require('../task/harvest');
const { getLastCraftFailure } = require('../task/tableCraft');
const { goals } = require('mineflayer-pathfinder');
const { isCraftingWindow } = require('../task/portableTable');
const { sleep, errorMessage, withTimeout, haltBot } = require('../core/utils');

const MAKE_DEFAULTS = {
    STATION_SIGN: '合成區',
    STATION_COMMANDS: [{ cmd: '/warp HIRO_QQX_2', wait: 7 }, { cmd: '/homes CRAFT', wait: 7 }],
    OUTPUT_SIGN: '成品',
    MATERIAL_SIGNS: { stone: '石頭', redstone: '紅石', stick: '木棒' },
    ROUND_MAX: 128
};

const MAKE_TIMING = {
    teleportWaitMs: config.TELEPORT_WAIT_MS,
    tableSearchDistance: 8,   // 合成區的工作台離 BOT 多遠內算數
    tableReach: 4,            // 超過這個距離先走過去再點
    tableOpenTimeoutMs: 4000,
    tableSettleMs: 500,       // 打開後等一下：伺服器有時連開兩次，用現在開著的那個
    actionPauseMs: 300,
    spareSlots: 2 // 背包留幾格給合成時的成品、零頭
};

/**
 * 會做的東西。plan(n, have) 回傳做 n 個要「身上有」多少材料（have 是身上現有的中間材料，例如火把）。
 * craft：依序合成的物品；made：最後的成品。
 */
const MAKE_RECIPES = {
    repeater: {
        label: '紅石中繼器',
        aliases: ['repeater', '中繼器', '紅石中繼器'],
        made: 'repeater',
        craft: ['redstone_torch', 'repeater'],
        needsTable: true,
        // 1 個中繼器：3 石頭、1 紅石、2 紅石火把（每個火把 1 木棒 + 1 紅石）
        plan(n, have) {
            const torches = Math.max(0, 2 * n - (have.redstone_torch || 0));
            return { stone: 3 * n, stick: torches, redstone: n + torches };
        }
    }
};

const state = { running: false, generation: 0, job: null };
// 合成本身（測試換成假的）
const deps = { craftAll, getLastCraftFailure };

function settings() {
    const custom = config.MAKE || {};
    return { ...MAKE_DEFAULTS, ...custom, MATERIAL_SIGNS: { ...MAKE_DEFAULTS.MATERIAL_SIGNS, ...(custom.MATERIAL_SIGNS || {}) } };
}

/** 「中繼器」「repeater」→ 配方；認不得回傳 null。 */
function findRecipe(name) {
    const key = String(name || '').trim().toLowerCase();
    return Object.values(MAKE_RECIPES).find((r) => r.aliases.some((a) => a.toLowerCase() === key)) || null;
}

/**
 * 解析 make 的參數：「中繼器 256」「中繼器」（做到材料用完）。
 * @returns {{recipe: object, count: number}|{error: string}}
 */
function parseMakeArgs(args) {
    const parts = String(args || '').trim().split(/\s+/).filter(Boolean);
    const names = Object.values(MAKE_RECIPES).map((r) => r.aliases[1] || r.aliases[0]).join('、');
    if (parts.length === 0) return { error: `用法：make 物品 [數量]，例如 make 中繼器 256（不寫數量就做到材料用完）。會做：${names}` };
    const recipe = findRecipe(parts[0]);
    if (!recipe) return { error: `不會做「${parts[0]}」，目前會做：${names}` };
    if (parts.length === 1 || /^(all|全部)$/i.test(parts[1])) return { recipe, count: Infinity };
    const count = Number(parts[1]);
    if (!Number.isInteger(count) || count <= 0 || count > 100000) return { error: `數量要是正整數：${parts[1]}` };
    return { recipe, count };
}

const countOf = (bot, name) => bot.inventory.items().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
const stacks = (count) => Math.ceil(count / 64);

/** 身上的材料和中間材料（給 plan 用）。 */
function haveOf(bot, recipe) {
    const have = {};
    for (const name of [...Object.keys(recipe.plan(1, {})), ...recipe.craft]) have[name] = countOf(bot, name);
    return have;
}

/** 做 n 個還要從箱子拿多少（身上有的扣掉；多的是負數）。 */
function shortfall(bot, recipe, n) {
    const have = haveOf(bot, recipe);
    const want = recipe.plan(n, have);
    const need = {};
    for (const [name, amount] of Object.entries(want)) need[name] = amount - (have[name] || 0);
    return need;
}

/** 背包空間夠做幾個（最多 limit）：要拿的材料疊數 + 成品 + 預留，不能超過空格。 */
function fitBySpace(bot, recipe, limit) {
    const empty = bot.inventory.emptySlotCount();
    for (let n = limit; n > 0; n -= n > 64 ? 64 : n > 16 ? 16 : 1) {
        const need = shortfall(bot, recipe, n);
        const slots = Object.values(need).reduce((sum, amount) => sum + (amount > 0 ? stacks(amount) : 0), 0) + stacks(n) + MAKE_TIMING.spareSlots;
        if (slots <= empty) return n;
    }
    return 0;
}

/** 箱子操作：從告示牌箱子拿 name 最多 amount 個；順手拿一張工作台（wantTable）。回傳實際拿了多少，打不開回傳 null。 */
async function takeFrom(bot, keyword, name, amount, isActive, wantTable = false) {
    // 合成區已經用「HIRO_NAGA 合成區」認過了，箱子上的告示牌只要有材料名稱就好
    const { chest: chestBlock, reason } = findSignChest(bot, keyword, { requireOwner: false });
    if (!chestBlock) return { taken: null, reason };
    const before = countOf(bot, name);
    const tableBefore = countOf(bot, 'crafting_table');
    let expected = 0;
    let expectTable = false;
    const result = await runChestTransaction(bot, chestBlock, {
        label: `合成拿${keyword}`,
        isCancelled: () => !isActive(),
        isDone: () => countOf(bot, name) >= before + expected && (!expectTable || countOf(bot, 'crafting_table') > tableBefore),
        work: async (chest) => {
            const items = chest.containerItems();
            const matching = items.filter((it) => it.name === name);
            const available = matching.reduce((sum, it) => sum + it.count, 0);
            // 重試時（重新開箱）扣掉上次已經拿到的；箱子開著時 bot.inventory 不會更新，關箱後才算數
            const already = countOf(bot, name) - before;
            const now = Math.min(amount - already, available);
            expected = already + Math.max(0, now);
            if (now > 0) {
                console.log(`📥 [合成] 從「${keyword}」拿 ${name} ×${now}（箱子裡有 ${available}）`);
                await chest.withdraw(matching[0].type, null, now);
                await sleep(MAKE_TIMING.actionPauseMs);
            }
            const table = wantTable && countOf(bot, 'crafting_table') === 0 && items.find((it) => it.name === 'crafting_table');
            if (table) {
                expectTable = true;
                console.log(`📥 [合成] 從「${keyword}」拿一張工作台`);
                await chest.withdraw(table.type, null, 1);
            }
            return undefined;
        }
    });
    if (!result.ok && result.reason !== 'unverified') return { taken: null, reason: `「${keyword}」箱子${result.reason === 'open_failed' ? '打不開' : `沒拿成（${result.reason}）`}` };
    return { taken: countOf(bot, name) - before };
}

/** 箱子操作：把身上的 name 放 amount 個（Infinity 全放）進告示牌箱子。回傳放了多少，打不開回傳 null。 */
async function putInto(bot, keyword, name, amount, isActive) {
    const { chest: chestBlock, reason } = findSignChest(bot, keyword, { requireOwner: false });
    if (!chestBlock) return { put: null, reason };
    const before = countOf(bot, name);
    const target = Math.max(0, before - amount);
    const result = await runChestTransaction(bot, chestBlock, {
        label: `合成放${keyword}`,
        isCancelled: () => !isActive(),
        isDone: () => countOf(bot, name) <= target,
        work: async (chest) => {
            let left = countOf(bot, name) - target;
            for (const item of bot.inventory.items().filter((it) => it.name === name)) {
                if (left <= 0) break;
                const n = Math.min(left, item.count);
                try {
                    await chest.deposit(item.type, null, n);
                } catch (err) {
                    return /full|滿/i.test(errorMessage(err)) ? `「${keyword}」箱子滿了` : undefined;
                }
                left -= n;
                await sleep(MAKE_TIMING.actionPauseMs);
            }
            return undefined;
        }
    });
    const put = before - countOf(bot, name);
    if (!result.ok && put === 0) return { put: null, reason: typeof result.reason === 'string' && result.reason.includes('滿') ? result.reason : `「${keyword}」箱子沒放成（${result.reason}）` };
    return { put, full: !result.ok };
}

/**
 * 為什麼找不到能用的配方：缺哪些材料（身上幾個／要幾個）、要工作台但沒有。都不缺回傳 null。
 * 測試的假 bot 沒有 recipesAll，也回傳 null。
 */
function whyCannotCraft(bot, itemName, tableOk) {
    const item = bot.registry.itemsByName && bot.registry.itemsByName[itemName];
    if (!item || typeof bot.recipesAll !== 'function') return null;
    const [recipe] = bot.recipesAll(item.id, null, true);
    if (!recipe) return `找不到 ${itemName} 的配方資料`;
    const parts = [];
    if (recipe.requiresTable && !tableOk) parts.push('要工作台，但身上沒有、合成區也沒找到');
    const missing = recipe.delta.filter((d) => d.count < 0).map((d) => {
        const name = bot.registry.items[d.id] ? bot.registry.items[d.id].name : d.id;
        const have = countOf(bot, name);
        return have < -d.count ? `${name} 身上 ${have}／要 ${-d.count}` : null;
    }).filter(Boolean);
    if (missing.length > 0) parts.push(`材料不夠：${missing.join('、')}`);
    return parts.length > 0 ? parts.join('；') : null;
}

/** 背包內容一行（除錯用）。 */
function describeBag(bot) {
    const counts = {};
    for (const it of bot.inventory.items()) counts[it.name] = (counts[it.name] || 0) + it.count;
    const text = Object.entries(counts).map(([name, count]) => `${name}×${count}`).join('、');
    return text || '空的';
}

/** 附近有沒有「HIRO_NAGA 合成區」告示牌（不用貼在箱子上）。 */
function nearStationSign(bot, keyword) {
    const signIds = bot.registry.blocksArray.filter((block) => block.name.includes('sign')).map((block) => block.id);
    const positions = bot.findBlocks({ matching: signIds, maxDistance: SIGN_CHEST_CONFIG.signSearchDistance, count: SIGN_CHEST_CONFIG.signSearchCount });
    return positions.some((pos) => {
        const text = getSignText(bot.blockAt(pos));
        return text.includes(config.SIGN_OWNER) && text.includes(keyword);
    });
}

/** 合成區放的工作台（BOT 附近 tableSearchDistance 格內），沒有回傳 null。 */
function findStationTable(bot) {
    const table = bot.registry.blocksByName && bot.registry.blocksByName.crafting_table;
    if (!table || typeof bot.findBlock !== 'function') return null;
    return bot.findBlock({ matching: table.id, maxDistance: MAKE_TIMING.tableSearchDistance }) || null;
}

/**
 * 右鍵點合成區的工作台打開視窗（只有 make 用；任務照舊用手上的隨身工作台）。打不開回傳 null。
 * @param {import('mineflayer').Bot} bot
 * @param {any} block 工作台方塊
 */
async function openStationTable(bot, block) {
    if (isCraftingWindow(bot.currentWindow)) return bot.currentWindow;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    try {
        if (bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > MAKE_TIMING.tableReach) {
            await withTimeout(bot.pathfinder.goto(new goals.GoalLookAtBlock(block.position, bot.world)), 15000, '走到工作台逾時')
                .catch((err) => console.log(`⚠️ [合成] 走到工作台失敗，直接試著點：${errorMessage(err)}`));
            haltBot(bot);
        }
        await withTimeout(bot.openBlock(block), MAKE_TIMING.tableOpenTimeoutMs, '工作台沒打開');
        await sleep(MAKE_TIMING.tableSettleMs);
        const window = bot.currentWindow;
        if (isCraftingWindow(window)) return window;
        if (window) bot.closeWindow(window);
        console.log(`⚠️ [合成] 點了工作台，打開的不是工作台視窗（${window ? window.type : '沒有視窗'}）`);
        return null;
    } catch (err) {
        console.log(`⚠️ [合成] 點合成區的工作台失敗：${errorMessage(err)}`);
        return null;
    }
}

/** 確認在合成區：附近有「HIRO_NAGA 合成區」告示牌就開工；沒有就依序送 STATION_COMMANDS 傳送過去再看一次。 */
async function goToStation(bot, s, isActive) {
    if (nearStationSign(bot, s.STATION_SIGN)) return { ok: true };
    const label = `「${config.SIGN_OWNER} ${s.STATION_SIGN}」告示牌`;
    if (!s.STATION_COMMANDS || s.STATION_COMMANDS.length === 0) return { ok: false, reason: `附近 16 格看不到${label}，config.js 的 MAKE.STATION_COMMANDS 也沒設定怎麼過去` };
    for (const { cmd, wait } of s.STATION_COMMANDS) {
        console.log(`🌀 [合成] 附近沒有${label}，傳送到合成區：${cmd}`);
        bot.chat(cmd);
        await sleep(wait === undefined ? MAKE_TIMING.teleportWaitMs : wait * 1000);
        if (!isActive()) return { ok: false, reason: 'cancelled' };
    }
    if (nearStationSign(bot, s.STATION_SIGN)) return { ok: true };
    return { ok: false, reason: `送了 ${s.STATION_COMMANDS.map((c) => c.cmd).join('、')} 後附近還是看不到${label}` };
}

/** 把身上這個配方的材料（不含中間材料）放回各自的箱子。 */
async function returnMaterials(bot, recipe, s, isActive) {
    for (const name of Object.keys(recipe.plan(1, {}))) {
        if (countOf(bot, name) > 0) await putInto(bot, s.MATERIAL_SIGNS[name] || name, name, Infinity, isActive);
    }
}

/**
 * 做一輪：拿材料 → 合成 → 放成品箱。
 * @returns {Promise<{made: number, stop?: string}>} stop：做不下去的原因（材料用完、箱子滿了…）
 */
async function makeRound(bot, recipe, want, s, isActive) {
    // 1. 這輪做幾個：不超過剩下的量、每輪上限、背包空間
    let n = fitBySpace(bot, recipe, Math.min(want, s.ROUND_MAX));
    if (n === 0) return { made: 0, stop: `背包太滿（剩 ${bot.inventory.emptySlotCount()} 格），先 storage 存倉再做` };

    // 2. 多的木棒（火把材料）先放回去，免得多做火把吃掉紅石
    const extra = -(shortfall(bot, recipe, n).stick || 0);
    if (extra > 0) await putInto(bot, s.MATERIAL_SIGNS.stick, 'stick', extra, isActive);
    if (!isActive()) return { made: 0, stop: 'cancelled' };

    // 3. 補材料（順手拿工作台）
    const shortages = [];
    let tableAsked = false;
    for (const [name, amount] of Object.entries(shortfall(bot, recipe, n))) {
        if (amount <= 0) continue;
        const keyword = s.MATERIAL_SIGNS[name] || name;
        const wantTable = recipe.needsTable && !findStationTable(bot) && countOf(bot, 'crafting_table') === 0;
        tableAsked ||= wantTable;
        const { taken, reason } = await takeFrom(bot, keyword, name, amount, isActive, wantTable);
        if (!isActive()) return { made: 0, stop: 'cancelled' };
        if (taken === null) return { made: 0, stop: reason };
        if (taken < amount) shortages.push(`${name}（箱子只拿到 ${taken}／要 ${amount}）`);
    }
    // 合成區放了工作台就直接點它；沒有才用手上的隨身工作台（身上沒有就從材料箱拿）
    const stationTable = recipe.needsTable ? findStationTable(bot) : null;
    // 材料都夠、沒開到放工作台的那個箱子：一個一個材料箱找工作台
    for (const keyword of Object.values(s.MATERIAL_SIGNS)) {
        if (!recipe.needsTable || stationTable || countOf(bot, 'crafting_table') > 0 || !isActive()) break;
        tableAsked = true;
        await takeFrom(bot, keyword, 'crafting_table', 1, isActive);
    }
    if (recipe.needsTable && !stationTable && countOf(bot, 'crafting_table') === 0) {
        return { made: 0, stop: `合成區附近沒有工作台，身上也沒有${tableAsked ? '、材料箱裡也沒有' : ''}：請在合成區放一張工作台` };
    }
    // 材料不夠：照拿到的量重算，多的木棒放回去
    if (shortages.length > 0) {
        while (n > 0 && Object.values(shortfall(bot, recipe, n)).some((amount) => amount > 0)) n -= 1;
        console.log(`⚠️ [合成] 材料不夠：${shortages.join('、')}，這輪只做 ${n} 個`);
        if (n === 0) return { made: 0, stop: `材料用完了：${shortages.join('、')}` };
        const extraStick = -(shortfall(bot, recipe, n).stick || 0);
        if (extraStick > 0) await putInto(bot, s.MATERIAL_SIGNS.stick, 'stick', extraStick, isActive);
    }

    // 4. 合成：依序做中間材料和成品
    const before = countOf(bot, recipe.made);
    for (const item of recipe.craft) {
        if (!isActive()) return { made: 0, stop: 'cancelled' };
        // 材料剛好，做完就停；中間材料已經夠的話沒有材料可做，直接跳過
        const tableOptions = stationTable ? { openTable: (b) => openStationTable(b, stationTable), tableAvailable: () => true } : {};
        await deps.craftAll(bot, item, { logLabel: '合成', ...tableOptions });
    }
    const made = countOf(bot, recipe.made) - before;
    if (made <= 0) {
        // 根本沒找到能用的配方時 craftAll 不會印任何東西（也沒有 lastFailure），這裡自己查缺什麼
        const tableOk = Boolean(stationTable) || countOf(bot, 'crafting_table') > 0;
        const missing = whyCannotCraft(bot, recipe.made, !recipe.needsTable || tableOk);
        const why = missing || deps.getLastCraftFailure();
        console.log(`🔍 [合成] ${recipe.label}沒做出來：${why || '（沒有記下原因）'}；身上：${describeBag(bot)}`);
        return { made: 0, stop: `合成${recipe.label}沒成功${why ? `：${String(why).split('\n')[0]}` : '（詳見小黑窗）'}` };
    }
    console.log(`🔨 [合成] 這輪做了 ${made} 個${recipe.label}`);

    // 5. 成品放進成品箱
    const { put, full, reason } = await putInto(bot, s.OUTPUT_SIGN, recipe.made, Infinity, isActive);
    if (put === null) return { made, stop: reason };
    if (full) return { made, stop: `成品箱滿了（身上還有 ${countOf(bot, recipe.made)} 個${recipe.label}）` };
    return { made, stop: shortages.length > 0 ? `材料用完了：${shortages.join('、')}` : undefined };
}

/**
 * 開始做。已經在做會先停掉舊的。
 * @param {import('mineflayer').Bot} bot
 * @param {object} recipe MAKE_RECIPES 的一個
 * @param {number} count 要做幾個（Infinity 做到材料用完）
 * @param {(text: string) => void} reply 回覆主人
 * @param {{onDone?: () => void}} [options] onDone：自己做完（不是被停掉）之後呼叫，例如恢復任務模式
 */
function startMake(bot, recipe, count, reply, options = {}) {
    stopMake();
    state.running = true;
    const generation = ++state.generation;
    const isActive = () => state.running && state.generation === generation && Boolean(bot.entity);
    const job = { recipe, count, made: 0 };
    state.job = job;
    const s = settings();
    const target = count === Infinity ? '做到材料用完' : `${count} 個`;
    console.log(`🔨 [合成] 開始做${recipe.label}：${target}`);

    (async () => {
        let stop;
        while (isActive() && job.made < count) {
            const station = await goToStation(bot, s, isActive);
            if (!station.ok) {
                stop = station.reason;
                break;
            }
            const round = await makeRound(bot, recipe, count - job.made, s, isActive);
            job.made += round.made;
            if (round.stop) {
                stop = round.stop;
                break;
            }
            if (count !== Infinity) console.log(`📈 [合成] ${recipe.label} ${job.made} / ${count}`);
        }
        if (stop === 'cancelled' || !isActive()) {
            console.log(`🛑 [合成] 停下來了，已做 ${job.made} 個${recipe.label}`);
            return;
        }
        await returnMaterials(bot, recipe, s, isActive);
        if (!isActive()) return; // 放材料時主人下了別的指令
        const made = job.made;
        // 沒寫數量的話，材料用完就是做完了
        const done = made >= count || (count === Infinity && made > 0 && String(stop).startsWith('材料用完了'));
        state.running = false;
        state.job = null;
        const leftTorches = countOf(bot, 'redstone_torch');
        const extra = leftTorches > 0 && recipe.made === 'repeater' ? `（身上留著 ${leftTorches} 個紅石火把，下次接著用）` : '';
        if (done) reply(`✅ 做好了：${made} 個${recipe.label}都放進「${s.OUTPUT_SIGN}」箱子${count === Infinity ? '（材料用完了）' : ''}${extra}。`);
        else reply(`${made > 0 ? '⚠️' : '❌'} ${recipe.label}做了 ${made} 個${count === Infinity ? '' : ` / ${count}`}後停下：${stop}${extra}`);
        if (options.onDone) options.onDone();
    })().catch((err) => {
        console.error('❌ [合成] 意外結束：', err);
        if (state.generation === generation) {
            state.running = false;
            state.job = null;
            reply(`❌ 合成意外中斷：${errorMessage(err)}`);
        }
    });
    return target;
}

function stopMake() {
    if (!state.running) return false;
    state.running = false;
    state.generation += 1;
    state.job = null;
    return true;
}

const isMakeRunning = () => state.running;
/** 正在做的：{ recipe, count, made }（受傷撤退、斷線後用來接著做）。 */
const currentMake = () => (state.job ? { ...state.job } : null);

module.exports = {
    startMake, stopMake, isMakeRunning, currentMake, parseMakeArgs, findRecipe,
    shortfall, fitBySpace, makeRound, goToStation, findStationTable, openStationTable, MAKE_RECIPES, MAKE_TIMING, settings, deps
};
