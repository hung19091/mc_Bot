// 向箱子借東西：任務開始時從任務點旁的箱子拿釣竿、飼料…，任務結束後放回同一個箱子。
// 拿的時候記下「哪個箱子、拿了哪些物品、拿之前用哪個 /warp 過去」，歸還時把身上這些物品全部放回去
// （用掉的就算了）；人已經不在箱子附近（例如拿完劍又傳送去打怪），就先用同一個 /warp 回去再放。
// 箱子裡沒有、又是自己做得出來的東西（例如釣竿，見 BORROW_CONFIG.craftWhenMissing）：去地下倉儲拿材料、
// 用門口的工作台做，再傳送回來繼續任務，結束後一樣放回這個箱子；做不出來就寫卡住記錄、跳過任務。
// 做不出來、但倉庫有放的東西（例如繁殖用的小麥，見 BORROW_CONFIG.storageWhenMissing）：直接去地下倉儲拿，流程一樣。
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
    // 箱子裡沒有就自己做的物品 → 做幾個（take 步驟可以寫 craft: 數量 改掉，craft: 0 不做）
    craftWhenMissing: { fishing_rod: 2 },
    // 箱子裡沒有就去地下倉儲拿的物品（拿 take 的 count 個，沒寫 count 拿一組；take 步驟寫 fromStorage: false 不拿）
    storageWhenMissing: ['wheat']
};

// 測試換得掉：到地下倉儲拿材料做東西、直接拿東西
const deps = {
    // 跟伺服器對一次背包；回傳有沒有真的對到（舊版 mineflayer 沒有 _syncWindow）
    syncInventory: async (bot) => {
        if (typeof bot._syncWindow !== 'function') return false;
        await require('./inventoryCraft').syncInventory(bot);
        return true;
    },
    craftFromStorage: (...args) => require('../sort/sortItems').craftFromStorage(...args),
    takeFromStorage: (...args) => require('../sort/sortItems').takeFromStorage(...args)
};

const CONTAINER_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);

const countItems = (bot, name) => bot.inventory.items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);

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
 * 從箱子拿出指定物品。箱子：chest 座標 > sign 告示牌關鍵字 > 預設告示牌。
 * - count 沒寫就整箱的這些物品都拿；寫了就每種各拿這麼多
 * - first：照 names 的順序，只拿箱子裡有的第一種（例如劍從最好的排到最差，拿一把最好的）
 * - optional：箱子裡沒有（或找不到箱子）就不拿，任務照常進行；沒寫的話丟出錯誤（步驟失敗，1 分鐘後重來）
 * - skipIfHave：身上已經有其中一種就不開箱，但一樣記下這個箱子，結束後把身上這些物品還進去
 * - via：要開箱時才送出的傳送指令（例如 /warp 你的基地）；搭配 skipIfHave，身上已經有就連傳送都省掉，
 *   歸還時再用它傳送過去、靠告示牌找箱子
 * - craft：箱子裡沒有（或找不到箱子）時，去地下倉儲拿材料做幾個（只拿一種物品時才有用）；沒寫照
 *   BORROW_CONFIG.craftWhenMissing（釣竿做 2 把）。做好傳送回 warp，結束後放回這個箱子；做不出來就發出
 *   「做不下去」，任務模式寫卡住記錄（logs/卡住/）並跳過任務
 * - fromStorage：箱子裡沒有時去地下倉儲拿 count 個（沒寫 count 拿一組）；沒寫照 BORROW_CONFIG.storageWhenMissing（小麥）。
 *   拿到傳送回 warp，結束後剩的放回這個箱子；拿不到一樣寫卡住記錄、跳過任務
 * @param {import('mineflayer').Bot} bot
 * @param {{names: string[], chest?: number[], sign?: string, count?: number, first?: boolean, optional?: boolean, skipIfHave?: boolean, via?: string, warp?: string|null}} options
 *   warp：拿東西前最後一個 cmd 步驟，歸還時人不在附近就用它傳送回來
 * @param {() => boolean} isActive
 * @returns {Promise<{chest: number[]|null, sign?: string, names: string[], warp: string|null}|null>}
 *   借用紀錄（chest 為 null 代表還沒去過箱子，歸還時傳送過去用告示牌找）；沒拿到或任務停止時為 null
 */
async function takeFromChest(bot, { names, chest: chestPos, sign, count, first = false, optional = false, skipIfHave = false, via = null, warp = null, craft, fromStorage }, isActive) {
    if (via) warp = via;
    const single = names.length === 1;
    const craftCount = craft ?? (single ? BORROW_CONFIG.craftWhenMissing[names[0]] : 0);
    const storageCount = single && (fromStorage ?? BORROW_CONFIG.storageWhenMissing.includes(names[0])) ? (count || 64) : 0;
    // 箱子裡沒有：先看能不能自己做，再看能不能去倉庫拿；都不行回傳 null（照原本丟錯或略過）
    const insteadOf = (chest, why) => {
        if (craftCount > 0) return supplyInstead(bot, { mode: 'craft', product: names[0], count: craftCount, chest, sign, warp }, why, isActive);
        if (storageCount > 0) return supplyInstead(bot, { mode: 'storage', product: names[0], count: storageCount, chest, sign, warp }, why, isActive);
        return null;
    };
    const owned = names.filter((name) => countItems(bot, name) > 0);
    if (skipIfHave && owned.length > 0) {
        const { chest: nearby } = findBorrowChest(bot, { chest: chestPos, sign });
        if (nearby) {
            const { x, y, z } = nearby.position;
            console.log(`🎒 [拿取] 身上已經有 ${owned.join('、')}，不開箱；結束後一樣還到 (${x}, ${y}, ${z}) 的箱子`);
            return { chest: [x, y, z], sign, names: owned, warp };
        }
        if (warp || chestPos) {
            console.log(`🎒 [拿取] 身上已經有 ${owned.join('、')}，不用去拿；結束後${warp ? ` ${warp} ` : ''}過去歸還`);
            return { chest: chestPos ?? null, sign, names: owned, warp };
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
    const { chest: signChest, reason } = findBorrowChest(bot, { chest: chestPos, sign });
    let chestBlock = signChest;
    let outcome = null;
    if (!chestBlock && !chestPos) {
        // 防呆：告示牌找不到（被擋、被拆、沒載入），翻伸手可得的箱子，有要的東西就拿
        const nearby = reachableContainers(bot);
        if (nearby.length > 0) console.log(`🔍 [拿取] ${reason}；改翻伸手可得的 ${nearby.length} 個箱子找 ${names.join('、')}`);
        for (const block of nearby) {
            if (!isActive()) return null;
            const tried = await withdrawFrom(bot, block, { names, count, first }, isActive);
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
        const instead = insteadOf(chestPos ?? null, text);
        if (instead) return instead;
        if (!optional) throw new Error(text);
        console.log(`⚠️ [拿取] ${text}，不拿 ${names.join('、')}，繼續任務`);
        return null;
    }

    const { result, empty, taken } = outcome || await withdrawFrom(bot, chestBlock, { names, count, first }, isActive);
    if (result.reason === 'cancelled') return null;
    if (!result.ok) {
        const text = empty ? `箱子裡沒有 ${names.join('、')}` : `從箱子拿 ${names.join('、')} 失敗（${result.reason}）`;
        const { x, y, z } = chestBlock.position;
        const instead = empty ? insteadOf([x, y, z], text) : null;
        if (instead) return instead;
        if (!optional) throw new Error(text);
        console.log(`ℹ️ [拿取] ${text}，不拿，繼續任務`);
        return null;
    }
    const { x, y, z } = chestBlock.position;
    return { chest: [x, y, z], sign, names: [...taken], warp };
}

const posText = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`;

/**
 * 箱子裡沒有 product：去地下倉儲拿材料做（mode 'craft'）或直接拿（mode 'storage'）count 個，
 * 好了傳送回 warp（任務點），回傳借用紀錄（結束後放回 chest／sign 的箱子）。
 * 做不出來、拿不到：發出「做不下去」事件（任務模式寫卡住記錄、跳過任務），再丟出錯誤停下這次的步驟。
 */
async function supplyInstead(bot, { mode, product, count, chest, sign, warp }, why, isActive) {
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
    return { chest, sign, names: [product], warp };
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
async function withdrawFrom(bot, chestBlock, { names, count, first }, isActive) {
    const before = new Map(names.map((name) => [name, countItems(bot, name)]));
    const taken = new Set();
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
                await container.withdraw(type, null, amount);
                taken.add(name);
                await sleep(BORROW_CONFIG.actionPauseMs);
            }
            return undefined;
        }
    });

    // 拿了哪些看身上實際多了什麼：拿到一半背包滿了（destination full）會丟錯誤，但其實已經拿到一部分
    for (const name of names) if (countItems(bot, name) > before.get(name)) taken.add(name);
    return { result, empty, taken };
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
        const toReturn = () => record.names.filter((name) => countItems(bot, name) > 0);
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

        let fullErrors = 0; // 放的時候伺服器說 destination full 幾次：BOT 以為的背包可能跟伺服器對不上，事後要對一次
        const deposit = () => runChestTransaction(bot, chestBlock, {
            label: '歸還',
            isCancelled: () => !isActive(),
            isDone: () => record.names.every((name) => countItems(bot, name) === 0),
            work: async (container) => {
                for (const item of bot.inventory.items().filter((entry) => record.names.includes(entry.name))) {
                    try {
                        await container.deposit(item.type, null, item.count);
                    } catch (err) {
                        if (/destination full/i.test(errorMessage(err))) fullErrors++;
                        throw err;
                    }
                    await sleep(BORROW_CONFIG.actionPauseMs);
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
            const left = record.names.map((name) => [name, countItems(bot, name)]).filter(([, n]) => n > 0);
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

module.exports = { takeFromChest, returnToChests, findBorrowChest, BORROW_CONFIG, deps };
