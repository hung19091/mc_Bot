// pathfinder 的走法設定。mineflayer 原廠的 new Movements(bot) 會挖開擋路的方塊、拿背包裡的方塊（泥土、圓石…）墊腳、疊柱子，
// 在別人的領地、農場、主人的基地走路會亂挖亂放。所以預設一律用 safeMovements：不挖、不墊方塊、不疊柱子。
// 只有挖礦模式（mining.js）要挖，才另外用原廠設定。
const { Movements } = require('mineflayer-pathfinder');

/** 不挖、不墊方塊、不疊柱子的走法（BOT 平常走路都用這個）。 */
function safeMovements(bot) {
    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    return movements;
}

/** 這個走法會不會挖或墊方塊（測試、檢查用）。 */
const isSafe = (movements) => Boolean(movements) && !movements.canDig && !movements.allow1by1towers
    && Array.isArray(movements.scafoldingBlocks) && movements.scafoldingBlocks.length === 0;

module.exports = { safeMovements, isSafe };
