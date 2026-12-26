// 倉儲區走路一律「不挖、不墊方塊、不疊柱子」。
// pathfinder 預設的移動設定（index.js 登入時、goToBlock 走完都會換回預設）會挖開擋路的方塊、往下挖地板、
// 拿背包裡的方塊墊腳：倉儲區的地板是主人鋪的（黑色羊毛），挖掉要手動補。

/** 改成不挖不墊的設定執行 fn，結束（含出錯）換回原本的設定。 */
async function withSafeMovements(bot, fn) {
    const movements = bot.pathfinder && bot.pathfinder.movements;
    const saved = movements && {
        canDig: movements.canDig,
        allow1by1towers: movements.allow1by1towers,
        scafoldingBlocks: movements.scafoldingBlocks,
        allowSprinting: movements.allowSprinting
    };
    if (movements) Object.assign(movements, { canDig: false, allow1by1towers: false, scafoldingBlocks: [], allowSprinting: true });
    try {
        return await fn(movements);
    } finally {
        if (movements) Object.assign(movements, saved);
    }
}

module.exports = { withSafeMovements };
