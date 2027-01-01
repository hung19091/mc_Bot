// 把要放的方塊拿到手上，確認伺服器那邊也真的拿著了。
//
// 1/1 00:20～00:22 蓋音階盒 v2：放完石頭接著放漏斗，19 個漏斗 BOT 記「隔空放沒反應」，現場卻變成石頭；
// 兩個箱子的位置變成發射器。mineflayer（1.17 以後）點背包是先在本地假設成功就回傳，伺服器把點擊退回時
// 才補送整個背包更正：換完馬上看 heldItem 讀到的是本地假設的「漏斗」，其實伺服器那邊手上還是石頭，
// 放下去就是石頭。要搬背包的換手（東西不在快捷欄）之後等背包封包安靜下來，再確認手上是不是它。
const HOLD_CONFIG = {
    retryMs: 400,     // 沒拿到的話等這麼久再換一次
    quietMs: 300,     // 換手後背包封包安靜這麼久，才當成伺服器已經確認
    maxSettleMs: 1500 // 最多等這麼久
};

const HOTBAR_START = 36;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等背包（視窗 0）的 window_items／set_slot 封包安靜 quietMs，最多 maxSettleMs。沒有連線物件（測試用的假 BOT）就不等。 */
async function settleInventory(bot) {
    const client = bot._client;
    if (!client || typeof client.on !== 'function') return;
    let last = Date.now();
    const onPacket = (packet) => {
        if (!packet || packet.windowId === undefined || packet.windowId === 0) last = Date.now();
    };
    client.on('window_items', onPacket);
    client.on('set_slot', onPacket);
    const start = Date.now();
    try {
        while (Date.now() - last < HOLD_CONFIG.quietMs && Date.now() - start < HOLD_CONFIG.maxSettleMs) {
            await sleep(50);
        }
    } finally {
        client.removeListener('window_items', onPacket);
        client.removeListener('set_slot', onPacket);
    }
}

/**
 * 把 name 拿到手上。要搬背包的換手會等伺服器確認；沒拿到就等一下再換，最多 tries 次。
 * @returns {Promise<boolean>} 最後手上是不是 name
 */
async function holdItem(bot, name, tries = 3) {
    for (let i = 0; i < tries; i++) {
        if (bot.heldItem && bot.heldItem.name === name) return true;
        const item = bot.inventory.items().find((it) => it.name === name);
        if (!item) return false;
        if (i > 0) await sleep(HOLD_CONFIG.retryMs);
        const moved = typeof item.slot !== 'number' || item.slot < HOTBAR_START;
        await bot.equip(item, 'hand');
        if (moved) await settleInventory(bot);
    }
    return Boolean(bot.heldItem && bot.heldItem.name === name);
}

/** 放失敗時那格變成什麼：變成別的方塊（多半是換手被退回、放成手上原本的東西）回傳說明，不然空字串。 */
function placedInstead(bot, pos, name, airNames) {
    const block = bot.blockAt(pos);
    if (!block || block.name === name || airNames.has(block.name)) return '';
    return `，那格變成了 ${block.name}（多半是換手被伺服器退回，放成手上原本的東西）`;
}

module.exports = { holdItem, placedInstead, settleInventory, HOLD_CONFIG };
