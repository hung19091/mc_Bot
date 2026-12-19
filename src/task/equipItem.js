// 把背包裡的東西拿到手上。不用 mineflayer 的 bot.equip：東西不在快捷欄時，它會先切快捷欄、再點背包把東西搬過去，
// 每點一下都等伺服器回應；這台伺服器有時不回，就卡到逾時，結果快捷欄切過去了、東西卻沒搬過來（手上拿錯東西或空手）。
// 這裡自己點：每一下最多等一小段就繼續（本地狀態點下去就已經改好），最後確認手上真的是那樣東西。
const { sleep } = require('../core/utils');
const { click, syncWindow, INVENTORY_CRAFT_CONFIG } = require('./inventoryCraft');

const HOTBAR_START = 36;
const HOTBAR_COUNT = 9;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {object} item bot.inventory 裡的物品
 * @returns {Promise<boolean>} 手上拿著這樣東西了
 */
async function equipToHand(bot, item) {
    const isHeld = () => Boolean(bot.heldItem) && bot.heldItem.type === item.type;
    if (isHeld()) return true;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);

    if (item.slot >= HOTBAR_START && item.slot < HOTBAR_START + HOTBAR_COUNT) {
        bot.setQuickBarSlot(item.slot - HOTBAR_START); // 已經在快捷欄：切過去就好
        return isHeld();
    }

    // 剛挖完方塊時點快捷欄，mineflayer 會先等一下；先等過去，點擊順序才不會亂
    if (bot.lastDigTime != null && Date.now() - bot.lastDigTime < INVENTORY_CRAFT_CONFIG.afterDigWaitMs) {
        await sleep(INVENTORY_CRAFT_CONFIG.afterDigWaitMs);
    }
    // 放到快捷欄的空格；沒有空格就換掉目前選的那格（被換下來的放回工作台原本的位置）
    let target = bot.inventory.firstEmptySlotRange(HOTBAR_START, HOTBAR_START + HOTBAR_COUNT);
    if (target == null) target = HOTBAR_START + bot.quickBarSlot;
    const source = item.slot;
    await click(bot, source, 0, 0);
    await click(bot, target, 0, 0);
    if (bot.inventory.selectedItem) await click(bot, source, 0, 0);
    bot.setQuickBarSlot(target - HOTBAR_START);
    if (isHeld()) return true;
    await syncWindow(bot, bot.inventory); // 本地跟伺服器對不上：重新對一次再看
    return isHeld();
}

module.exports = { equipToHand };
