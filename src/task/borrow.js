// 向箱子借東西：任務開始時從任務點旁的箱子拿釣竿、飼料…，任務結束後放回同一個箱子。
// 拿的時候記下「哪個箱子、拿了哪些物品、拿之前用哪個 /warp 過去」，歸還時把身上這些物品全部放回去
// （用掉的就算了）；人已經不在箱子附近（例如拿完劍又傳送去打怪），就先用同一個 /warp 回去再放。
// 箱子裡沒有或不夠，不管什麼物品都照同一套（見 supplyPlan）：倉儲清單有就去地下倉儲拿，沒有但材料倉庫都有
// 就拿材料用門口的工作台做（例如釣竿），再傳送回來繼續任務，結束後一樣放回這個箱子；
// 倉儲清單沒有的不去（不白跑一趟）。整個沒有又補不到就寫卡住記錄、跳過任務。
const { Vec3 } = require('vec3');
const { TASK_SUPPLY_SIGN_KEYWORD, TELEPORT_WAIT_MS } = require('../../config');
const { runChestTransaction, findSignChest } = require('../mining/signChest');
const { sleep, errorMessage } = require('../core/utils');
const { zhName } = require('../core/itemNames');

const BORROW_CONFIG = {
    returnMaxDistance: 32,  // 歸還時離箱子超過這個距離，就先用拿東西時的 /warp 傳送回去
    warpWaitMs: TELEPORT_WAIT_MS,
    actionPauseMs: 300,
    fallbackReach: 4.5,     // 找不到告示牌時，翻眼睛到箱子中心這麼近（伸手可得）的箱子
    // 箱子裡沒有、take 又沒寫 count 時，去地下倉儲補幾個；沒列的補一疊（釣竿、剪刀這類不能疊的就是 1 個）
    missingCount: { fishing_rod: 2 },
    // 歸還前先把磨損嚴重的合成修好（兩個合一個，耐久加總＋5%）；只修這些、沒附魔的（合成會洗掉附魔）
    repairItems: ['fishing_rod'],
    repairWornRatio: 0.5,   // 剩下的耐久不到一半算磨損嚴重，找另一個合
    repairMaxRounds: 10,
    // 拿有耐久的東西（count: 'task' 算過耐久總計）：耐久總計不夠就多拿，最多拿到這麼多個
    maxDurableTake: 6,
    // 拿的時候箱子裡有兩個以上磨損嚴重的（repairItems 才算），順便拿出來現場合成修好，最多拿這麼多個
    repairTakeMax: 4
};

// 測試換得掉：到地下倉儲拿材料做東西、直接拿東西、看倉儲清單
const deps = {
    // 跟伺服器對一次背包；回傳有沒有真的對到（舊版 mineflayer 沒有 _syncWindow）
    syncInventory: async (bot) => {
        if (typeof bot._syncWindow !== 'function') return false;
        await require('./inventoryCraft').syncInventory(bot);
        return true;
    },
    craftFromStorage: (...args) => require('../sort/sortItems').craftFromStorage(...args),
    // 背包兩格的東西合成一個（修復耐久）；回傳有沒有成功
    combine: (bot, slotA, slotB) => require('./inventoryCraft').combineInInventory(bot, slotA, slotB),
    takeFromStorage: (...args) => require('../sort/sortItems').takeFromStorage(...args),
    // 倉儲清單記了箱子的物品（Set）；還沒設定分類倉儲回傳 null
    storedNames: () => require('../sort/sortItems').storedItemNames(),
    // product 的配方材料（物品名稱陣列）；找不到配方回傳 null
    recipeMaterials: (bot, product) => {
        const item = bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[product];
        if (!item || typeof bot.recipesAll !== 'function') return null;
        const recipe = (bot.recipesAll(item.id, null, true) || [])[0];
        if (!recipe) return null;
        return recipe.delta.filter((d) => d.count < 0).map((d) => bot.registry.items[d.id] && bot.registry.items[d.id].name);
    }
};

const CONTAINER_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);

const countItems = (bot, name) => bot.inventory.items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);

/** 有耐久的東西（工具、釣竿、剪刀…）：借了幾個就只還幾個，任務中撿到的同種東西不算借的。 */
const isDurable = (bot, name) => Boolean(bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[name]
    && bot.registry.itemsByName[name].maxDurability);

/** 記下有耐久的東西各借了幾個（其他東西照舊全部還）；沒有就回傳 undefined，紀錄不加 counts。 */
function durableCounts(bot, entries) {
    const counts = {};
    for (const [name, n] of entries) if (n > 0 && isDurable(bot, name)) counts[name] = (counts[name] || 0) + n;
    return Object.keys(counts).length > 0 ? counts : undefined;
}

const withCounts = (record, counts) => (counts ? { ...record, counts } : record);

/** 物品剩下的耐久（0–max）；讀不到當全新。 */
function remainingDurability(item) {
    const max = item.maxDurability || 0;
    const used = Number(item.durabilityUsed) || 0;
    return Math.max(0, max - used);
}

function isEnchanted(item) {
    try {
        return Array.isArray(item.enchants) && item.enchants.length > 0;
    } catch {
        return false;
    }
}

/**
 * 要合成修復的兩個：沒附魔的同種東西裡，剩最少的那個不到 repairWornRatio，
 * 跟另一個剩最少、加起來不超過全新的合（不浪費耐久）。沒有可以合的回傳 null。
 * @param {{slot: number, remaining: number, max: number, enchanted?: boolean}[]} list
 * @returns {[number, number]|null} 兩個的背包槽
 */
function planRepair(list, wornRatio = BORROW_CONFIG.repairWornRatio) {
    const plain = list.filter((it) => !it.enchanted && it.max > 0 && it.remaining < it.max).sort((a, b) => a.remaining - b.remaining);
    if (plain.length < 2) return null;
    const worst = plain[0];
    if (worst.remaining >= worst.max * wornRatio) return null;
    const partner = plain.slice(1).find((it) => worst.remaining + it.remaining <= worst.max);
    return partner ? [worst.slot, partner.slot] : null;
}

/** 身上這種東西磨損嚴重的，兩兩合成修好（一次合一對，合完重看背包）。回傳合了幾次。 */
async function repairWorn(bot, name, label = '歸還') {
    let merged = 0;
    for (let round = 0; round < BORROW_CONFIG.repairMaxRounds; round++) {
        const list = bot.inventory.items().filter((item) => item.name === name)
            .map((item) => ({ slot: item.slot, remaining: remainingDurability(item), max: item.maxDurability || 0, enchanted: isEnchanted(item) }));
        const pair = planRepair(list);
        if (!pair) break;
        const [a, b] = pair.map((slot) => list.find((it) => it.slot === slot));
        let ok = false;
        try {
            ok = await deps.combine(bot, a.slot, b.slot);
        } catch (err) {
            console.log(`⚠️ [${label}] 合成修復${zhName(name)}出錯：${errorMessage(err)}`);
        }
        if (!ok) {
            console.log(`⚠️ [${label}] 合成修復${zhName(name)}沒成功（剩 ${a.remaining}＋${b.remaining}），照原樣用`);
            break;
        }
        merged++;
        console.log(`🔧 [${label}] 兩把磨損的${zhName(name)}合成一把（耐久 ${a.remaining}＋${b.remaining} → 約 ${Math.min(a.max, a.remaining + b.remaining + Math.floor(a.max * 0.05))} / ${a.max}）`);
    }
    return merged;
}

/** 指定座標的那格是箱子或木桶就回傳，否則 null。 */
function chestAt(bot, chestPos) {
    const block = bot.blockAt(new Vec3(...chestPos));
    return block && CONTAINER_NAMES.has(block.name) ? block : null;
}

/**
 * 找要借東西的箱子：有寫座標就用那格；沒寫就找附近寫著「主人 ID＋關鍵字」的告示牌旁邊的箱子
 * （關鍵字預設是 config 的 TASK_SUPPLY_SIGN_KEYWORD，例如「釣竿飼料區」）。
 * @returns {{chest: any|null, reason?: string}}
 */
function findBorrowChest(bot, { chest: chestPos, sign } = {}) {
    if (chestPos) {
        const chest = chestAt(bot, chestPos);
        return chest ? { chest } : { chest: null, reason: `(${chestPos.join(', ')}) 不是箱子或木桶` };
    }
    return findSignChest(bot, sign || TASK_SUPPLY_SIGN_KEYWORD);
}

/**
 * 箱子裡沒有（或不夠）的 product 要怎麼補，只看 BOT 記的倉儲清單、不傳送：
 * 倉儲清單有這種物品的箱子 → 'storage'；沒有但做得出來（配方的材料倉庫都有；木棍倉庫沒有也行，
 * 門口原木箱做得出來）→ 'craft'；都不行（或還沒設定分類倉儲）→ null，並回傳原因。
 * @returns {{mode: 'storage'|'craft'|null, why?: string}}
 */
function supplyPlan(bot, product, { allowCraft = true } = {}) {
    const stored = deps.storedNames();
    if (!stored) return { mode: null, why: '還沒設定分類倉儲' };
    if (stored.has(product)) return { mode: 'storage' };
    if (!allowCraft) return { mode: null, why: `倉儲清單沒有${zhName(product)}` };
    const materials = deps.recipeMaterials(bot, product);
    if (!materials || materials.length === 0) return { mode: null, why: `倉儲清單沒有${zhName(product)}，也不是做得出來的東西` };
    const lacking = [...new Set(materials)].filter((name) => !name || (!stored.has(name) && name !== 'stick'));
    if (lacking.length > 0) return { mode: null, why: `倉儲清單沒有${zhName(product)}，要做的材料${lacking.map((n) => zhName(n || '?')).join('、')}也沒有` };
    return { mode: 'craft' };
}

/** 箱子裡沒有、take 沒寫 count 時，從倉庫補幾個：missingCount 有寫照寫的，不然一疊（不能疊的 1 個）。 */
function missingAmount(bot, product) {
    if (BORROW_CONFIG.missingCount[product]) return BORROW_CONFIG.missingCount[product];
    const item = bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[product];
    return (item && item.stackSize) || 64;
}

/**
 * 從箱子拿出指定物品。箱子：chest 座標 > sign 告示牌關鍵字 > 預設告示牌。
 * - count 沒寫就整箱的這些物品都拿；寫了就每種各拿這麼多
 * - first：照 names 的順序，只拿箱子裡有的第一種（例如劍從最好的排到最差，拿一把最好的）
 * - optional：箱子裡沒有（或找不到箱子）、地下倉儲也補不到就不拿，任務照常進行；沒寫的話丟出錯誤（步驟失敗，1 分鐘後重來）
 * - skipIfHave：身上已經有其中一種就不開箱，但一樣記下這個箱子，結束後把身上這些物品還進去
 * - via：要開箱時才送出的傳送指令（例如 /warp 你的基地）；搭配 skipIfHave，身上已經有就連傳送都省掉，
 *   歸還時再用它傳送過去、靠告示牌找箱子
 * 箱子裡沒有（或找不到箱子）、或拿到的比 need 少，不管是什麼物品都照同一套去地下倉儲補（見 supplyPlan）：
 *   倉儲清單有這種物品 → 去拿；沒有但材料倉庫都有 → 拿材料用門口工作台做（例如釣竿）；
 *   補好傳送回 warp 繼續任務，結束後剩的放回這個箱子。清單裡沒有的就不去（不白跑一趟）。
 *   整個沒有、又補不到：發出「做不下去」，任務模式寫卡住記錄（logs/卡住/）並跳過任務；只是不夠、補不到就用拿到的繼續。
 * - fromStorage: false 不去地下倉儲；craft: 0 只拿現成的不自己做，craft: 數量 自己做時做幾個
 * - need：至少要有幾個才夠（count: 'task' 時是任務真的還差的量，count 是補成整組的量）；沒寫就是 count
 * - durability：有耐久的東西，身上＋拿的耐久總計至少要這麼多（count: 'task' 算的）；不夠就多拿（最多 maxDurableTake 個）
 *   拿的時候箱子裡有兩個以上磨損嚴重的（repairItems），順便拿出來現場合成修好
 * @param {import('mineflayer').Bot} bot
 * @param {{names: string[], chest?: number[], sign?: string, count?: number, need?: number, first?: boolean, optional?: boolean, skipIfHave?: boolean, via?: string, warp?: string|null, craft?: number, fromStorage?: boolean}} options
 *   warp：拿東西前最後一個 cmd 步驟，歸還時人不在附近就用它傳送回來
 * @param {() => boolean} isActive
 * @returns {Promise<{chest: number[]|null, sign?: string, names: string[], warp: string|null}|null>}
 *   借用紀錄（chest 為 null 代表還沒去過箱子，歸還時傳送過去用告示牌找）；沒拿到或任務停止時為 null
 */
async function takeFromChest(bot, { names, chest: chestPos, sign, count, need, durability, first = false, optional = false, skipIfHave = false, via = null, warp = null, craft, fromStorage }, isActive) {
    if (via) warp = via;
    const single = names.length === 1;
    const useStorage = fromStorage !== false;
    // 要去倉庫補哪一種：只拿一種就是它；first（例如劍從好排到差）挑倉儲清單有的第一種
    const productToSupply = () => {
        if (!useStorage) return null;
        if (single) return names[0];
        if (!first) return null;
        const stored = deps.storedNames();
        return (stored && names.find((name) => stored.has(name))) || null;
    };
    // 箱子裡沒有：照倉儲清單決定去倉庫拿或拿材料做；都不行回傳 null（照原本丟錯或略過）
    const insteadOf = async (chest, why) => {
        const product = productToSupply();
        if (!product) return null;
        const plan = supplyPlan(bot, product, { allowCraft: single && craft !== 0 });
        if (!plan.mode) {
            console.log(`ℹ️ [拿取] ${why}；${plan.why}，不去地下倉儲`);
            return null;
        }
        const amount = plan.mode === 'craft' && craft > 0 ? craft : (count || missingAmount(bot, product));
        return supplyInstead(bot, { mode: plan.mode, product, count: amount, chest, sign, warp, optional }, why, isActive);
    };
    const owned = names.filter((name) => countItems(bot, name) > 0);
    const ownedCounts = () => durableCounts(bot, owned.map((name) => [name, countItems(bot, name)]));
    if (skipIfHave && owned.length > 0) {
        const { chest: nearby } = findBorrowChest(bot, { chest: chestPos, sign });
        if (nearby) {
            const { x, y, z } = nearby.position;
            console.log(`🎒 [拿取] 身上已經有 ${owned.join('、')}，不開箱；結束後一樣還到 (${x}, ${y}, ${z}) 的箱子`);
            return withCounts({ chest: [x, y, z], sign, names: owned, warp }, ownedCounts());
        }
        if (warp || chestPos) {
            console.log(`🎒 [拿取] 身上已經有 ${owned.join('、')}，不用去拿；結束後${warp ? ` ${warp} ` : ''}過去歸還`);
            return withCounts({ chest: chestPos ?? null, sign, names: owned, warp }, ownedCounts());
        }
        console.log(`⚠️ [拿取] 身上已經有 ${owned.join('、')}，不用拿；但附近找不到箱子，結束後沒辦法歸還`);
        return null;
    }

    if (via) {
        console.log(`🌀 [拿取] 傳送去拿 ${names.join('、')}：${via}`);
        bot.chat(via);
        await sleep(BORROW_CONFIG.warpWaitMs);
        if (!isActive()) return null;
    }
    const startCount = single ? countItems(bot, names[0]) : 0;
    const { chest: signChest, reason } = findBorrowChest(bot, { chest: chestPos, sign });
    let chestBlock = signChest;
    let outcome = null;
    if (!chestBlock && !chestPos) {
        // 防呆：告示牌找不到（被擋、被拆、沒載入），翻伸手可得的箱子，有要的東西就拿
        const nearby = reachableContainers(bot);
        if (nearby.length > 0) console.log(`🔍 [拿取] ${reason}；改翻伸手可得的 ${nearby.length} 個箱子找 ${names.join('、')}`);
        for (const block of nearby) {
            if (!isActive()) return null;
            const tried = await withdrawFrom(bot, block, { names, count, first, durability }, isActive);
            if (tried.result.reason === 'cancelled') return null;
            if (tried.result.ok) {
                console.log(`✅ [拿取] 在 ${posText(block.position)} 的箱子找到了（告示牌找不到，用翻的）`);
                chestBlock = block;
                outcome = tried;
                break;
            }
        }
    }
    if (!chestBlock) {
        const text = chestPos ? reason : `${reason}，伸手可得的箱子也沒有 ${names.join('、')}`;
        const instead = await insteadOf(chestPos ?? null, text);
        if (instead || !isActive()) return instead;
        if (!optional) throw new Error(text);
        console.log(`⚠️ [拿取] ${text}，不拿 ${names.join('、')}，繼續任務`);
        return null;
    }

    const { result, empty, taken, gained, worn } = outcome || await withdrawFrom(bot, chestBlock, { names, count, first, durability }, isActive);
    if (result.reason === 'cancelled') return null;
    const { x, y, z } = chestBlock.position;
    if (!result.ok) {
        const text = empty ? `箱子裡沒有 ${names.join('、')}` : `從箱子拿 ${names.join('、')} 失敗（${result.reason}）`;
        const instead = empty ? await insteadOf([x, y, z], text) : null;
        if (instead || !isActive()) return instead;
        if (!optional) throw new Error(text);
        console.log(`ℹ️ [拿取] ${text}，不拿，繼續任務`);
        return null;
    }
    const record = withCounts({ chest: [x, y, z], sign, names: [...taken], warp }, durableCounts(bot, gained));
    // 順便從箱子拿出來的磨損品（見 withdrawDurable）：現場兩兩合成修好，任務結束一起還回去
    for (const name of worn || []) if (countItems(bot, name) >= 2) await repairWorn(bot, name, '拿取');
    // 箱子裡有、但不夠：差的去地下倉儲補（只補現成的，不自己做）；補不到就用拿到的繼續
    const atLeast = need ?? count;
    if (single && useStorage && atLeast > 0) {
        const got = countItems(bot, names[0]) - startCount;
        if (got < atLeast) {
            const fetched = await topUp(bot, { product: names[0], short: atLeast - got, got, warp }, isActive);
            if (record.counts && record.counts[names[0]] != null) record.counts[names[0]] += fetched;
        }
    }
    return isActive() ? record : null;
}

const posText = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`;

/** 箱子只拿到 got 個、還差 short 個：倉儲清單有就去地下倉儲補，補完傳送回任務點。補不到只印出來，用拿到的繼續。回傳補了幾個。 */
async function topUp(bot, { product, short, got, warp }, isActive) {
    const plan = supplyPlan(bot, product, { allowCraft: false });
    const head = `箱子只拿到 ${got} 個${zhName(product)}，還差 ${short} 個`;
    if (!plan.mode) {
        console.log(`ℹ️ [拿取] ${head}；${plan.why}，先用拿到的`);
        return 0;
    }
    console.log(`📦 [拿取] ${head}，去地下倉儲補`);
    let fetched;
    try {
        fetched = await deps.takeFromStorage(bot, product, short, isActive);
    } catch (err) {
        fetched = { ok: false, got: 0, reason: errorMessage(err) };
    }
    if (!isActive()) return 0;
    if (fetched.ok) console.log(`✅ [拿取] 從倉庫補了 ${fetched.got} 個${zhName(product)}${fetched.got < short ? `（還差 ${short - fetched.got} 個，倉庫只有這些）` : ''}`);
    else console.log(`⚠️ [拿取] 倉庫也補不到${zhName(product)}（${fetched.reason}），先用拿到的 ${got} 個`);
    if (warp) {
        console.log(`🌀 [拿取] 傳送回任務點：${warp}`);
        bot.chat(warp);
        await sleep(BORROW_CONFIG.warpWaitMs);
    }
    return fetched.ok ? fetched.got || 0 : 0;
}

/**
 * 箱子裡沒有 product：去地下倉儲拿材料做（mode 'craft'）或直接拿（mode 'storage'）count 個，
 * 好了傳送回 warp（任務點），回傳借用紀錄（結束後放回 chest／sign 的箱子）。
 * 做不出來、拿不到：optional 的印出來、回傳 null（不拿，繼續任務）；不然發出「做不下去」事件
 * （任務模式寫卡住記錄、跳過任務），再丟出錯誤停下這次的步驟。
 */
async function supplyInstead(bot, { mode, product, count, chest, sign, warp, optional = false }, why, isActive) {
    const crafting = mode === 'craft';
    console.log(`${crafting ? '🔨' : '📦'} [拿取] ${why}，去地下倉儲${crafting ? '拿材料做' : '拿'} ${count} 個${zhName(product)}`);
    let made;
    try {
        made = crafting
            ? await deps.craftFromStorage(bot, product, count, isActive)
            : await deps.takeFromStorage(bot, product, count, isActive);
    } catch (err) {
        made = { ok: false, made: 0, reason: errorMessage(err) };
    }
    if (!isActive()) return null;
    if (!made.ok) {
        const reason = `${why}，${crafting ? `自己做${zhName(product)}也失敗` : `地下倉儲也拿不到${zhName(product)}`}：${made.reason}`;
        if (optional) {
            console.log(`⚠️ [拿取] ${reason}，不拿，繼續任務`);
            if (warp) {
                bot.chat(warp);
                await sleep(BORROW_CONFIG.warpWaitMs);
            }
            return null;
        }
        console.log(`❌ [拿取] ${reason}`);
        const { GIVE_UP_EVENT } = require('./craftCycle');
        bot.emit(GIVE_UP_EVENT, { reason });
        throw new Error(reason);
    }
    console.log(`✅ [拿取] ${crafting ? `做好 ${made.made}` : `從倉庫拿了 ${made.got}`} 個${zhName(product)}${warp ? `，傳送回任務點：${warp}` : ''}；任務結束後放回${chest ? ` (${chest.join(', ')}) 的` : '「' + (sign || TASK_SUPPLY_SIGN_KEYWORD) + '」'}箱子`);
    if (warp) {
        bot.chat(warp);
        await sleep(BORROW_CONFIG.warpWaitMs);
        if (!isActive()) return null;
    }
    return withCounts({ chest, sign, names: [product], warp }, durableCounts(bot, [[product, crafting ? made.made : made.got]]));
}

/** 伸手可得的箱子、木桶，近的先；大箱子兩半只留一個。 */
function reachableContainers(bot) {
    if (typeof bot.findBlocks !== 'function' || !bot.entity) return [];
    const ids = bot.registry.blocksArray.filter((block) => CONTAINER_NAMES.has(block.name)).map((block) => block.id);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const blocks = bot.findBlocks({ matching: ids, maxDistance: Math.ceil(BORROW_CONFIG.fallbackReach) + 2, count: 64 })
        .map((pos) => bot.blockAt(pos))
        .filter((block) => block && CONTAINER_NAMES.has(block.name) && block.position.offset(0.5, 0.5, 0.5).distanceTo(eye) <= BORROW_CONFIG.fallbackReach)
        .sort((a, b) => a.position.distanceTo(eye) - b.position.distanceTo(eye));
    const picked = [];
    for (const block of blocks) {
        const otherHalf = block.name === 'chest' && picked.some((p) => p.name === 'chest' && p.position.y === block.position.y
            && Math.abs(p.position.x - block.position.x) + Math.abs(p.position.z - block.position.z) === 1);
        if (!otherHalf) picked.push(block);
    }
    return picked;
}

/**
 * 開箱拿 names。回傳 { result, empty, taken }：result.ok 代表身上真的多了；empty 代表箱子裡沒有這些東西。
 */
async function withdrawFrom(bot, chestBlock, { names, count, first, durability }, isActive) {
    const before = new Map(names.map((name) => [name, countItems(bot, name)]));
    const taken = new Set();
    const worn = new Set(); // 順便拿出來要合成修好的
    let empty = false;
    const result = await runChestTransaction(bot, chestBlock, {
        label: '拿取',
        isCancelled: () => !isActive(),
        isDone: () => names.some((name) => countItems(bot, name) > before.get(name)),
        work: async (container) => {
            const stacks = container.containerItems().filter((item) => names.includes(item.name));
            if (stacks.length === 0) {
                empty = true;
                return '箱子裡沒有';
            }
            const totals = new Map();
            for (const item of stacks) totals.set(item.type, { name: item.name, count: (totals.get(item.type)?.count ?? 0) + item.count });
            let entries = [...totals.entries()];
            if (first) {
                const best = names.find((name) => entries.some(([, entry]) => entry.name === name));
                entries = entries.filter(([, entry]) => entry.name === best).slice(0, 1);
            }
            for (const [type, { name, count: available }] of entries) {
                const amount = Math.min(count ?? (first ? 1 : available), available);
                console.log(`📥 [拿取] 從箱子拿 ${name} x${amount}`);
                if (!(await withdrawDurable(bot, container, name, amount, durability, () => worn.add(name)))) await container.withdraw(type, null, amount);
                taken.add(name);
                await sleep(BORROW_CONFIG.actionPauseMs);
            }
            return undefined;
        }
    });

    // 拿了哪些看身上實際多了什麼：拿到一半背包滿了（destination full）會丟錯誤，但其實已經拿到一部分
    for (const name of names) if (countItems(bot, name) > before.get(name)) taken.add(name);
    const gained = names.map((name) => [name, countItems(bot, name) - before.get(name)]);
    return { result, empty, taken, gained, worn };
}

/**
 * 有耐久的東西從開著的箱子拿 amount 個：耐久剩最多的先拿（Shift 點箱子那段的格子）。
 * 不是有耐久的東西、或箱子視窗沒有格子資料（舊版、測試）回傳 false，照 mineflayer 的 withdraw 拿。
 */
async function withdrawDurable(bot, container, name, amount, durability = null, onWorn = () => { }) {
    const windowSlots = Array.isArray(container.slots) && container.inventoryStart != null && typeof bot.clickWindow === 'function';
    if (!isDurable(bot, name) || !windowSlots) return false;
    const list = container.slots.slice(0, container.inventoryStart)
        .map((item, slot) => ({ item, slot }))
        .filter(({ item }) => item && item.name === name)
        .sort((a, b) => remainingDurability(b.item) - remainingDurability(a.item));
    const { picks, total, extra } = pickDurable(list.map(({ item }) => item), amount, durability, ownedDurability(bot, name));
    if (picks.length === 0) return false;
    if (durability) {
        const more = picks.length > amount ? `，耐久總計不夠多拿 ${picks.length - amount} 個` : '';
        console.log(`🎒 [拿取] ${zhName(name)}耐久總計 ${total}（要 ${durability}${more}）${total < durability ? '，箱子裡的全拿了還是不夠' : ''}`);
    }
    if (extra > 0) {
        console.log(`🔧 [拿取] 箱子裡有 ${extra} 個磨損嚴重的${zhName(name)}，一起拿出來合成修好`);
        onWorn();
    }
    for (const index of picks) {
        await bot.clickWindow(list[index].slot, 0, 1);
        await sleep(BORROW_CONFIG.actionPauseMs);
    }
    return true;
}

/** 身上這種東西剩下的耐久總計。 */
const ownedDurability = (bot, name) => bot.inventory.items().filter((item) => item.name === name)
    .reduce((sum, item) => sum + remainingDurability(item), 0);

/**
 * 從箱子裡（items 已照剩下的耐久由多到少排）挑要拿的：先拿 amount 個；有 durability 就拿到身上＋拿的耐久總計夠
 * （最多 maxDurableTake 個）；剩下的裡磨損嚴重的（repairItems、沒附魔）有兩個以上，再拿出來合成修好（最多 repairTakeMax 個）。
 * @returns {{picks: number[], total: number, extra: number}} picks：items 的索引；total：耐久總計（不含拿來修的）；extra：拿來修的個數
 */
function pickDurable(items, amount, durability = null, owned = 0) {
    const picks = [];
    let total = owned;
    for (let i = 0; i < items.length; i++) {
        const enough = picks.length >= amount && (!durability || total >= durability || picks.length >= BORROW_CONFIG.maxDurableTake);
        if (enough) break;
        picks.push(i);
        total += remainingDurability(items[i]);
    }
    let extra = 0;
    if (items[0] && BORROW_CONFIG.repairItems.includes(items[0].name)) {
        const worn = [];
        for (let i = picks.length; i < items.length; i++) {
            const item = items[i];
            if (!isEnchanted(item) && item.maxDurability > 0 && remainingDurability(item) < item.maxDurability * BORROW_CONFIG.repairWornRatio) worn.push(i);
        }
        if (worn.length >= 2) {
            const n = Math.min(worn.length, BORROW_CONFIG.repairTakeMax);
            const take = worn.slice(0, n - (n % 2)); // 成對拿，兩兩合成
            picks.push(...take);
            extra = take.length;
        }
    }
    return { picks, total, extra };
}

/**
 * 開著的箱子裡放進 amount 個 name。有耐久的一個一個放、耐久剩最多的先放（留給下次任務用），
 * 箱子視窗有背包那段的格子就直接 Shift 點那一格；沒有（舊版、測試）就照 mineflayer 的 deposit。
 */
async function depositName(bot, container, name, amount) {
    if (amount <= 0) return;
    const durable = isDurable(bot, name);
    const windowSlots = Array.isArray(container.slots) && container.inventoryStart != null && typeof bot.clickWindow === 'function';
    if (durable && windowSlots) {
        const picks = container.slots
            .map((item, slot) => ({ item, slot }))
            .filter(({ item, slot }) => item && item.name === name && slot >= container.inventoryStart && slot < (container.inventoryEnd ?? container.slots.length))
            .sort((a, b) => remainingDurability(b.item) - remainingDurability(a.item))
            .slice(0, amount);
        for (const { slot } of picks) {
            await bot.clickWindow(slot, 0, 1);
            await sleep(BORROW_CONFIG.actionPauseMs);
        }
        return;
    }
    let left = amount;
    const stacks = bot.inventory.items().filter((entry) => entry.name === name)
        .sort((a, b) => (durable ? remainingDurability(b) - remainingDurability(a) : 0));
    for (const item of stacks) {
        if (left <= 0) break;
        const n = Math.min(item.count, left);
        await container.deposit(item.type, null, n);
        left -= n;
        await sleep(BORROW_CONFIG.actionPauseMs);
    }
}

/**
 * 把借來的東西放回原本的箱子。失敗只印出來，不影響任務流程。
 * @param {import('mineflayer').Bot} bot
 * @param {{chest: number[], names: string[], warp?: string|null, uncraft?: {item: string, into: string}}[]} records
 *   uncraft：歸還前先把身上的 item 拆回 into 再還（例如合成循環剩下的紅石方塊拆回紅石粉，箱子只放紅石粉）
 * @param {() => boolean} isActive
 * @returns {Promise<string[]>} 沒能放回去的說明（全部成功為空陣列）；另外帶兩個 Set：
 *   problems.unreturned 沒還成的紀錄、problems.chestFull 其中是因為箱子滿了放不進去的（例如漏斗一直補貨的公共箱）
 */
async function returnToChests(bot, records, isActive) {
    const problems = [];
    // 不列舉：呼叫端照舊當成字串陣列用（印出、比對都不受影響）
    Object.defineProperty(problems, 'unreturned', { value: new Set() });
    Object.defineProperty(problems, 'chestFull', { value: new Set() });
    for (const record of records) {
        if (!isActive()) {
            records.forEach((r) => problems.unreturned.add(r));
            return problems;
        }
        const before = problems.length;
        await returnOne(bot, record, isActive, problems);
        if (problems.length > before) problems.unreturned.add(record);
    }
    return problems;
}

/** 歸還一筆紀錄；有問題就推進 problems（箱子滿了另外記在 problems.chestFull）。 */
async function returnOne(bot, record, isActive, problems) {
    {
        // 有耐久的東西只還借的數量（record.counts）：任務中撿到的同種東西（例如釣魚釣上來的釣竿）留在身上，存倉收進地下倉庫
        const cap = (name) => (record.counts && record.counts[name] != null ? record.counts[name] : Infinity);
        const keepOf = (name) => Math.max(0, countItems(bot, name) - cap(name));
        let keep = new Map(record.names.map((name) => [name, keepOf(name)]));
        const toReturn = () => record.names.filter((name) => countItems(bot, name) > keep.get(name));
        const leftover = () => (record.uncraft ? countItems(bot, record.uncraft.item) : 0);
        let names = toReturn();
        if (names.length === 0 && leftover() === 0) return; // 全部用完了（例如釣竿釣到壞）
        if (names.length === 0) names = [...record.names];

        let chestPos = record.chest;
        const where = () => (chestPos ? `箱子 (${chestPos.join(', ')})` : `「${record.sign || TASK_SUPPLY_SIGN_KEYWORD}」箱子`);
        const tooFar = () => !chestPos || bot.entity.position.distanceTo(new Vec3(...chestPos)) > BORROW_CONFIG.returnMaxDistance;
        if (tooFar() && record.warp) {
            console.log(`🌀 [歸還] 不在${where()}旁邊，先傳送過去：${record.warp}`);
            bot.chat(record.warp);
            await sleep(BORROW_CONFIG.warpWaitMs);
            if (!isActive()) return;
        }
        if (!chestPos) {
            const { chest: found, reason } = findBorrowChest(bot, { sign: record.sign });
            if (!found) {
                problems.push(`${names.join('、')} → ${where()}：${reason}`);
                return;
            }
            const { x, y, z } = found.position;
            chestPos = [x, y, z];
        }
        const label = `${names.join('、')} → ${where()}`;
        if (tooFar()) {
            problems.push(`${label}：離箱子太遠${record.warp ? `（${record.warp} 後還是太遠）` : ''}`);
            return;
        }
        const chestBlock = chestAt(bot, chestPos);
        if (!chestBlock) {
            problems.push(`${label}：箱子不見了`);
            return;
        }
        for (const name of record.names) {
            if (BORROW_CONFIG.repairItems.includes(name) && countItems(bot, name) >= 2) await repairWorn(bot, name);
            if (!isActive()) return;
        }
        keep = new Map(record.names.map((name) => [name, keepOf(name)]));
        const extras = record.names.filter((name) => keep.get(name) > 0);
        if (extras.length > 0) {
            console.log(`🎒 [歸還] 只還借的數量；多出來的 ${extras.map((name) => `${zhName(name)}×${keep.get(name)}`).join('、')}（任務中撿到的）留在身上，存倉時收進地下倉庫`);
        }

        let fullErrors = 0; // 放的時候伺服器說 destination full 幾次：BOT 以為的背包可能跟伺服器對不上，事後要對一次
        const deposit = () => runChestTransaction(bot, chestBlock, {
            label: '歸還',
            isCancelled: () => !isActive(),
            isDone: () => record.names.every((name) => countItems(bot, name) <= keep.get(name)),
            work: async (container) => {
                for (const name of record.names) {
                    try {
                        await depositName(bot, container, name, countItems(bot, name) - keep.get(name));
                    } catch (err) {
                        if (/destination full/i.test(errorMessage(err))) fullErrors++;
                        throw err;
                    }
                }
                return undefined;
            }
        });
        /**
         * 放完「看起來」身上沒有了，但中途伺服器說過箱子滿了：跟伺服器對一次背包再看。
         * 實測漏斗一直補貨的骨粉箱：BOT 以為放回去了（印「已放回」），其實身上還有一坨。
         * @returns {Promise<string>} 已放回的說明；對完身上還有就回傳 null
         */
        const confirmReturned = async () => {
            if (fullErrors === 0) return `📤 [歸還] 已放回：${label}`;
            if (!(await deps.syncInventory(bot))) return `📤 [歸還] 看起來放回去了：${label}（中途伺服器說箱子滿了，又沒辦法跟伺服器對背包，不確定有沒有全部放進去）`;
            const left = record.names.map((name) => [name, countItems(bot, name) - keep.get(name)]).filter(([, n]) => n > 0);
            if (left.length === 0) return `📤 [歸還] 已放回：${label}（中途伺服器說箱子滿了，跟伺服器對過背包，確認真的放進去了）`;
            problems.push(`${label}：箱子滿了，跟伺服器對過背包，身上還有 ${left.map(([name, n]) => `${zhName(name)}×${n}`).join('、')} 沒放進去（箱子可能滿了）`);
            problems.chestFull.add(record);
            return null;
        };

        try {
            if (leftover() > 0) {
                // 先拆回材料再還（箱子只放材料）；背包放不下就先把拆好的放進去騰空間，再接著拆
                const { item, into } = record.uncraft;
                const { craftAll } = require('./harvest'); // 用到才載入
                console.log(`🔨 [歸還] 身上還有 ${item}×${leftover()}，先拆回 ${into} 再放回去`);
                for (let round = 0; round < 10 && leftover() > 0 && isActive(); round++) {
                    const before = leftover();
                    await craftAll(bot, into, { logLabel: '歸還' });
                    if (leftover() < before) continue;
                    if (countItems(bot, into) === 0) break; // 拆不動，也沒東西可以先放進去騰空間
                    await deposit();
                }
                if (leftover() > 0) problems.push(`${item}×${leftover()} 沒拆完（背包太滿？），留在身上`);
                if (!isActive()) return;
            }
            if (toReturn().length === 0) {
                console.log(`📤 [歸還] 已放回：${label}`);
                return;
            }
            const result = await deposit();
            if (result.ok) {
                const text = await confirmReturned();
                if (text) console.log(text);
            }
            else if (result.reason !== 'cancelled') {
                // 箱子開得了、東西卻放不進去：幾乎都是箱子滿了（漏斗一直補貨的公共箱常這樣）
                problems.push(`${label}：${result.reason}（箱子可能滿了）`);
                problems.chestFull.add(record);
            }
        } catch (err) {
            problems.push(`${label}：${errorMessage(err)}`);
            if (/destination full/i.test(errorMessage(err))) problems.chestFull.add(record);
        }
    }
}

module.exports = { takeFromChest, returnToChests, findBorrowChest, supplyPlan, planRepair, repairWorn, pickDurable, BORROW_CONFIG, deps };
