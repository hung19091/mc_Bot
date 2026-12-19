// 用背包的 2×2 合成格合成一份。不用 mineflayer 的 bot.craft：它每點一下合成格都要等伺服器回傳「結果格」，
// 但配方還沒擺完時結果格沒變（空→空），這台伺服器不會回傳，bot.craft 就一直卡到逾時（實測「合成逾時」）。
// 這裡自己點：每一下最多等一小段就繼續，擺完再等結果格出現、Shift 點結果格收進背包。
const { sleep } = require('../core/utils');

const INVENTORY_CRAFT_CONFIG = {
    clickWaitMs: 150,      // 每點一下最多等伺服器回應這麼久（不等也沒關係，本地狀態已經先改好了）
    resultWaitMs: 2000,    // 擺完材料後，等結果格出現
    syncWaitMs: 2000
};

const GRID_SLOTS = [1, 2, 3, 4]; // 背包合成格：1 2 / 3 4；0 是結果格
const INVENTORY_START = 9;       // 背包 9–35、快捷欄 36–44

/** 點一下，最多等 clickWaitMs；伺服器沒回也繼續（避免卡住）。 */
async function click(bot, slot, mouseButton, mode) {
    const clicking = bot.clickWindow(slot, mouseButton, mode).catch(() => {});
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

/**
 * 合成一份。成功回傳 true；材料不夠、配方放不進 2×2、結果格一直沒出現都回傳 false（會把材料收回背包）。
 * @param {import('mineflayer').Bot} bot
 * @param {object} recipe bot.recipesFor 給的配方
 */
async function craftInInventory(bot, recipe) {
    const placements = planGrid(recipe);
    if (!placements) return false;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);

    await clearGrid(bot);
    await dropCursorIntoInventory(bot);

    for (const { slot, id } of placements) {
        const source = bot.inventory.slots.findIndex((item, index) => index >= INVENTORY_START && item && item.type === id);
        if (source < 0) {
            await clearGrid(bot);
            return false;
        }
        await click(bot, source, 0, 0);  // 拿起整疊
        await click(bot, slot, 1, 0);    // 右鍵放一個到合成格
        await click(bot, source, 0, 0);  // 剩下的放回原位
        await dropCursorIntoInventory(bot); // 原位被自動撿到的東西佔了就找別格
    }

    const resultType = recipe.result.id;
    const deadline = Date.now() + INVENTORY_CRAFT_CONFIG.resultWaitMs;
    while (Date.now() < deadline && bot.inventory.slots[0]?.type !== resultType) await sleep(50);
    if (bot.inventory.slots[0]?.type !== resultType) {
        await clearGrid(bot);
        await syncInventory(bot);
        return false;
    }

    await click(bot, 0, 0, 1);  // Shift 點結果格：做出來的直接進背包
    await clearGrid(bot);       // 理論上已經用完，保險
    await syncInventory(bot);
    return true;
}

module.exports = { craftInInventory, planGrid, INVENTORY_CRAFT_CONFIG };
