// 用背包的 2×2 合成格合成（玄武岩這類）。3×3 要工作台的配方在 tableCraft.js，兩邊分開，互不影響。
// 用背包的 2×2 合成格合成。不用 mineflayer 的 bot.craft：它每點一下合成格都要等伺服器回傳「結果格」，
// 但配方還沒擺完時結果格沒變（空→空），這台伺服器不會回傳，bot.craft 就一直卡到逾時（實測「合成逾時」）。
// 這裡自己點：每一下最多等一小段就繼續，擺完再等結果格出現、Shift 點結果格收進背包。
//
// 一次做一批：每格放同樣多的材料（最多一整組 64），Shift 點結果格一次就合成那麼多份。
// 背包剛好有夠多整組時直接把整組放進去（最快）；不然用右鍵一個一個分。
// 每放完一格都等伺服器的封包安靜下來、確認那格真的放夠才放下一格（點太快時伺服器會一直重送整個背包，
// 拿還沒更新的樣子挑材料會點錯格）。
const { sleep } = require('../core/utils');
const { placeWithRecipeBook } = require('./recipeBook');

const INVENTORY_CRAFT_CONFIG = {
    clickWaitMs: 150,      // 每點一下最多等伺服器回應這麼久（不等也沒關係，本地狀態已經先改好了）
    resultWaitMs: 2000,    // 擺完材料後，等結果格出現
    syncWaitMs: 2000,
    rightClickGapMs: 25,   // 右鍵分材料時每下間隔（不等伺服器，只是別一次塞太多封包）
    maxBatch: 64,          // 每格最多放幾個（一組）
    afterDigWaitMs: 600,   // 剛挖完方塊點快捷欄，mineflayer 會先等一下；先等過去，點擊順序才不會亂
    settleQuietMs: 300,    // 每放完一格，等這麼久沒收到背包封包才算伺服器處理完
    settleMaxMs: 2000,     // 一直有封包（例如站在出料口一直撿東西）最多等這麼久
    slotAttempts: 3        // 一格沒放夠最多補幾次
};

const GRID_SLOTS = [1, 2, 3, 4]; // 背包合成格：1 2 / 3 4；0 是結果格
const INVENTORY_START = 9;       // 背包 9–35、快捷欄 36–44
const OFFHAND_SLOT = 45;

let lastFailure = null; // 最近一次合成失敗的原因與當時狀態（只用來印出來，不影響合成）

/** 最近一次合成失敗時記下的說明；沒有失敗過回傳 null。 */
function getLastInventoryCraftFailure() {
    return lastFailure;
}

const itemText = (item) => (item ? `${item.name ?? `#${item.type}`}×${item.count}` : '空');

/** 合成格、結果格、游標、左手、背包材料數、開著的視窗：失敗時印出來對照。 */
function describeInventory(bot, placements) {
    try {
        return inventoryText(bot, placements);
    } catch (err) {
        return `（狀態讀不出來：${err.message}）`; // 只是印出來用，不能讓合成因此出錯
    }
}

function inventoryText(bot, placements) {
    const slots = bot.inventory.slots;
    const ids = [...new Set(placements.map(({ id }) => id))];
    const owned = ids.map((id) => {
        const name = bot.registry && bot.registry.items[id] ? bot.registry.items[id].name : `#${id}`;
        const total = stacksOf(bot, id).reduce((sum, { item }) => sum + item.count, 0);
        return `${name} ${total}`;
    }).join('、');
    const window = bot.currentWindow ? `${bot.currentWindow.type}（id ${bot.currentWindow.id}）` : '沒有';
    const empty = slots.filter((item, slot) => slot >= INVENTORY_START && slot < OFFHAND_SLOT && !item).length;
    return `合成格 [${GRID_SLOTS.map((slot) => itemText(slots[slot])).join(', ')}]、結果格 ${itemText(slots[0])}、`
        + `游標 ${itemText(bot.inventory.selectedItem)}、左手 ${itemText(slots[OFFHAND_SLOT])}、背包材料 ${owned}、背包空格 ${empty}、開著的視窗 ${window}`;
}

/** 合成期間收到的視窗封包數，依視窗 id 分開（看伺服器有沒有回應、回的是哪個視窗）。 */
function watchPackets(bot) {
    const counts = {};
    const client = bot._client;
    if (!client || typeof client.on !== 'function') return { text: () => '（沒有連線資訊）', stop: () => {} };
    const listener = (name) => (packet) => {
        const key = `${name}@${packet.windowId}`;
        counts[key] = (counts[key] || 0) + 1;
    };
    const onItems = listener('window_items');
    const onSlot = listener('set_slot');
    client.on('window_items', onItems);
    client.on('set_slot', onSlot);
    return {
        text: () => Object.entries(counts).map(([key, n]) => `${key}×${n}`).join('、') || '一個都沒有',
        stop: () => {
            client.removeListener('window_items', onItems);
            client.removeListener('set_slot', onSlot);
        }
    };
}

let clickErrors = []; // 這一批點擊丟出的錯誤（只記前幾個，印出來用）

/** 點一下，最多等 clickWaitMs；伺服器沒回也繼續（避免卡住）。 */
async function click(bot, slot, mouseButton, mode) {
    const clicking = bot.clickWindow(slot, mouseButton, mode).catch((err) => {
        if (clickErrors.length < 3) clickErrors.push(`點槽 ${slot}：${err && err.message ? err.message : err}`);
    });
    await Promise.race([clicking, sleep(INVENTORY_CRAFT_CONFIG.clickWaitMs)]);
}

/** 跟伺服器對一次整個背包（mineflayer 4.39 才有 _syncWindow），沒有就略過。 */
async function syncInventory(bot) {
    if (typeof bot._syncWindow !== 'function') return;
    await Promise.race([bot._syncWindow(bot.inventory).catch(() => {}), sleep(INVENTORY_CRAFT_CONFIG.syncWaitMs)]);
}

/**
 * 配方要擺在哪幾格、擺什麼。只處理放得進 2×2 的配方，放不進回傳 null。
 * @returns {{slot: number, id: number}[]|null}
 */
function planGrid(recipe) {
    if (recipe.requiresTable) return null;
    const placements = [];
    if (recipe.inShape) {
        if (recipe.inShape.length > 2 || recipe.inShape.some((row) => row.length > 2)) return null;
        recipe.inShape.forEach((row, y) => row.forEach((ingredient, x) => {
            if (ingredient.id !== -1) placements.push({ slot: 1 + x + 2 * y, id: ingredient.id });
        }));
    } else if (recipe.ingredients) {
        if (recipe.ingredients.length > 4) return null;
        recipe.ingredients.forEach((ingredient, index) => placements.push({ slot: GRID_SLOTS[index], id: ingredient.id }));
    }
    return placements.length > 0 ? placements : null;
}

/** 合成格裡有東西（例如上次失敗留下的）就 Shift 點回背包。 */
async function clearGrid(bot) {
    for (const slot of GRID_SLOTS) {
        if (bot.inventory.slots[slot]) await click(bot, slot, 0, 1);
    }
}

/** 手上（游標）拿著東西就放回背包空格或同種的堆疊。 */
async function dropCursorIntoInventory(bot) {
    const held = bot.inventory.selectedItem;
    if (!held) return;
    const target = bot.inventory.slots.findIndex((item, slot) => slot >= INVENTORY_START
        && (!item || (item.type === held.type && item.count < item.stackSize)));
    if (target >= 0) await click(bot, target, 0, 0);
}

const isInventorySlot = (slot) => slot >= INVENTORY_START;

/** 背包（不含合成格、游標）裡這種物品總數。 */
function countInInventory(bot, id) {
    return bot.inventory.slots.reduce((sum, item, slot) => (isInventorySlot(slot) && item && item.type === id ? sum + item.count : sum), 0);
}

/** 背包裡這種物品的堆疊（不含合成格、游標），大的在前。 */
function stacksOf(bot, id) {
    return bot.inventory.slots
        .map((item, slot) => ({ item, slot }))
        .filter(({ item, slot }) => isInventorySlot(slot) && item && item.type === id)
        .sort((a, b) => b.item.count - a.item.count);
}

/** 這批每格放幾個：每種材料的總數 ÷ 用到的格數，取最小，最多一組。 */
function batchSize(bot, placements) {
    const uses = new Map();
    for (const { id } of placements) uses.set(id, (uses.get(id) || 0) + 1);
    let size = INVENTORY_CRAFT_CONFIG.maxBatch;
    for (const [id, needed] of uses) {
        const total = stacksOf(bot, id).reduce((sum, { item }) => sum + item.count, 0);
        size = Math.min(size, Math.floor(total / needed));
    }
    return size;
}

/**
 * 等背包的封包安靜下來：點太快時伺服器每下都會重送整個背包，還在路上的舊內容會蓋掉 BOT 看到的樣子，
 * 拿舊的樣子挑下一疊材料就會點到已經空掉（或換了位置）的格子（實測第 4 格一直沒放進去）。
 * 一段時間沒收到背包封包，BOT 看到的就是伺服器處理完所有點擊後的樣子。
 */
async function settle(bot) {
    const client = bot._client;
    if (!client || typeof client.on !== 'function') return;
    const startedAt = Date.now();
    let lastPacketAt = startedAt;
    const onPacket = (packet) => { if (packet.windowId === 0) lastPacketAt = Date.now(); };
    client.on('window_items', onPacket);
    client.on('set_slot', onPacket);
    try {
        while (Date.now() - lastPacketAt < INVENTORY_CRAFT_CONFIG.settleQuietMs
            && Date.now() - startedAt < INVENTORY_CRAFT_CONFIG.settleMaxMs) {
            await sleep(25);
        }
    } finally {
        client.removeListener('window_items', onPacket);
        client.removeListener('set_slot', onPacket);
    }
}

/** 合成格這一格現在有幾個這種材料（放的是別的東西就先 Shift 點回背包，回傳 0）。 */
async function amountInGrid(bot, slot, id) {
    const item = bot.inventory.slots[slot];
    if (!item) return 0;
    if (item.type === id) return item.count;
    await click(bot, slot, 0, 1);
    await settle(bot);
    return bot.inventory.slots[slot] && bot.inventory.slots[slot].type === id ? bot.inventory.slots[slot].count : 0;
}

/**
 * 每格放 size 個。整組夠用（每格都有一疊 ≥ size 的獨立堆疊）就整疊放進去；
 * 否則拿起一疊、右鍵一個一個放。右鍵不等伺服器回應，只隔一小段時間。
 * 每放完一格都等封包安靜、確認那格真的夠了才放下一格；不夠就補（最多 slotAttempts 次）。
 */
async function fillGrid(bot, placements, size) {
    const remaining = new Map(); // 每種材料還有幾格要放
    for (const { id } of placements) remaining.set(id, (remaining.get(id) || 0) + 1);
    for (const { slot, id } of placements) {
        remaining.set(id, remaining.get(id) - 1);
        for (let attempt = 1; ; attempt++) {
            // 游標上還拿著東西（伺服器晚到的封包把「拿起來」蓋回去了）先放回背包，不然背包裡找不到材料
            // （實測：合成格 3 格各 1 個、游標拿著 1～2 個、背包材料 0）
            if (bot.inventory.selectedItem) {
                await dropCursorIntoInventory(bot);
                await settle(bot);
            }
            const inGrid = await amountInGrid(bot, slot, id);
            if (inGrid >= size) break;
            if (attempt > INVENTORY_CRAFT_CONFIG.slotAttempts) return false;
            const need = size - inGrid;
            const stacks = stacksOf(bot, id);
            const total = stacks.reduce((sum, { item }) => sum + item.count, 0);
            // 整疊放進去後，剩下的還夠後面每格放 size 個，才整疊放（多放的會在合成完收回背包）
            const whole = inGrid === 0 && stacks.find(({ item }) => item.count >= size && total - item.count >= size * remaining.get(id));
            if (whole) {
                await click(bot, whole.slot, 0, 0);   // 拿起整疊
                await click(bot, slot, 0, 0);         // 整疊放進合成格
            } else if (!(await rightClickInto(bot, slot, id, need))) {
                return false;
            }
            await settle(bot);
        }
    }
    return true;
}

/** 拿起材料、右鍵一個一個放進合成格，放 need 個；背包裡沒有這種材料回傳 false。 */
async function rightClickInto(bot, slot, id, need) {
    let placed = 0;
    while (placed < need) {
        const source = stacksOf(bot, id)[0];
        if (!source) return false;
        await click(bot, source.slot, 0, 0);  // 拿起一疊
        const take = Math.min(need - placed, bot.inventory.selectedItem ? bot.inventory.selectedItem.count : 0);
        for (let i = 0; i < take; i++) {
            bot.clickWindow(slot, 1, 0).catch(() => {}); // 右鍵放一個；本地狀態馬上更新，不用等
            await sleep(INVENTORY_CRAFT_CONFIG.rightClickGapMs);
        }
        placed += take;
        await click(bot, source.slot, 0, 0);  // 剩下的放回原位
        await dropCursorIntoInventory(bot);   // 原位被自動撿到的東西佔了就找別格
        if (take === 0) return false;
    }
    return true;
}

/**
 * 合成一批。回傳合成了幾份（0 = 材料不夠、配方放不進 2×2、或結果格一直沒出現；材料會收回背包）。
 * @param {import('mineflayer').Bot} bot
 * @param {object} recipe bot.recipesFor 給的配方
 */
async function craftInInventory(bot, recipe) {
    clickErrors = [];
    const packets = watchPackets(bot);
    try {
        return await craftBatch(bot, recipe, packets);
    } finally {
        packets.stop();
    }
}

/** 點擊錯誤與收到的封包，接在失敗原因後面。 */
function extraText(packets) {
    return `\n    收到的視窗封包：${packets.text()}${clickErrors.length > 0 ? `\n    點擊錯誤：${clickErrors.join('；')}` : ''}`;
}

async function craftBatch(bot, recipe, packets) {
    const placements = planGrid(recipe);
    if (!placements) return 0;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    if (bot.lastDigTime != null && Date.now() - bot.lastDigTime < INVENTORY_CRAFT_CONFIG.afterDigWaitMs) {
        await sleep(INVENTORY_CRAFT_CONFIG.afterDigWaitMs);
    }

    await clearGrid(bot);
    await dropCursorIntoInventory(bot);

    const size = batchSize(bot, placements);
    // 先用合成書讓伺服器自己擺；擺不好就收回材料、照舊一格一格放
    let filled = false;
    if (size >= 1) {
        const book = await placeWithRecipeBook(bot, recipe, { windowId: 0, slots: () => bot.inventory.slots, grid: GRID_SLOTS });
        filled = book.ok;
        if (!filled && !book.skipped) {
            await clearGrid(bot);
            await dropCursorIntoInventory(bot);
            await settle(bot);
        }
    }
    if (!filled) filled = size >= 1 && await fillGrid(bot, placements, size);
    if (!filled) {
        lastFailure = size < 1
            ? `材料不夠一批（每格要 1 個）：${describeInventory(bot, placements)}`
            : `擺材料時背包裡找不到要放的材料（每格要放 ${size} 個）：${describeInventory(bot, placements)}${extraText(packets)}`;
        await clearGrid(bot);
        await dropCursorIntoInventory(bot);
        return 0;
    }

    const resultType = recipe.result.id;
    const deadline = Date.now() + INVENTORY_CRAFT_CONFIG.resultWaitMs;
    while (Date.now() < deadline && bot.inventory.slots[0]?.type !== resultType) await sleep(50);
    if (bot.inventory.slots[0]?.type !== resultType) {
        // 先記下 BOT 以為的樣子，再跟伺服器對一次、記下伺服器說的樣子：兩邊不一樣就是狀態對不上
        const local = describeInventory(bot, placements);
        await syncInventory(bot);
        lastFailure = `擺完材料（每格 ${size} 個）等 ${INVENTORY_CRAFT_CONFIG.resultWaitMs / 1000} 秒結果格沒出現。`
            + `\n    BOT 以為：${local}\n    伺服器說：${describeInventory(bot, placements)}${extraText(packets)}`;
        await clearGrid(bot);
        await syncInventory(bot);
        return 0;
    }

    // Shift 點結果格：合成格裡每格有幾個就連做幾份，做出來的直接進背包。
    // 做了幾份看背包裡成品實際多了多少（跟伺服器對過之後），不看合成格：背包沒空位時伺服器一份都不會做
    const resultCount = recipe.result.count || 1;
    const before = countInInventory(bot, resultType);
    const expected = Math.min(...placements.map(({ slot }) => bot.inventory.slots[slot]?.count ?? 0));
    await click(bot, 0, 0, 1);
    await clearGrid(bot);       // 背包滿了做不完，或材料多放的，收回背包
    await syncInventory(bot);
    const crafted = Math.floor((countInInventory(bot, resultType) - before) / resultCount);
    if (crafted <= 0) {
        lastFailure = `結果格有 ${recipe.result.count || 1} 個成品，但 Shift 點之後背包裡的成品沒變多（本來應該做 ${expected} 份）：`
            + `${describeInventory(bot, placements)}${extraText(packets)}`;
        return 0;
    }
    return crafted;
}

/**
 * 兩個同種、有耐久的東西（例如兩把磨損的釣竿）放進背包合成格合成一個：原版的修復配方，
 * 耐久是兩個剩下的加起來、再多送 5%（上限是全新），附魔會消失（呼叫端要自己避開有附魔的）。
 * mineflayer 不認得這種特殊配方（recipesFor 找不到），所以自己點：A 放合成格 1、B 放 2，等結果格出現再 Shift 點收進背包。
 * @param {number} slotA 背包槽（9–44）
 * @param {number} slotB
 * @returns {Promise<boolean>} 有沒有真的合成（兩個變一個）
 */
async function combineInInventory(bot, slotA, slotB) {
    const first = bot.inventory.slots[slotA];
    const second = bot.inventory.slots[slotB];
    if (!first || !second || first.type !== second.type) return false;
    const type = first.type;
    const countOf = () => countInInventory(bot, type);
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    await clearGrid(bot);
    await dropCursorIntoInventory(bot);
    const before = countOf();
    await click(bot, slotA, 0, 0);
    await click(bot, GRID_SLOTS[0], 0, 0);
    await click(bot, slotB, 0, 0);
    await click(bot, GRID_SLOTS[1], 0, 0);
    const deadline = Date.now() + INVENTORY_CRAFT_CONFIG.resultWaitMs;
    while (Date.now() < deadline && bot.inventory.slots[0]?.type !== type) await sleep(50);
    if (bot.inventory.slots[0]?.type !== type) {
        lastFailure = `修復合成：擺好兩個之後結果格沒出現：${describeInventory(bot, [{ id: type }])}`;
        await clearGrid(bot);
        await dropCursorIntoInventory(bot);
        await syncInventory(bot);
        return false;
    }
    await click(bot, 0, 0, 1);
    await clearGrid(bot);
    await dropCursorIntoInventory(bot);
    await syncInventory(bot);
    return countOf() === before - 1;
}

module.exports = { craftInInventory, combineInInventory, getLastInventoryCraftFailure, planGrid, click, syncInventory, INVENTORY_CRAFT_CONFIG };
