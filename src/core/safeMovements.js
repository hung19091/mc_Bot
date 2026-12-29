// pathfinder 的走法設定。mineflayer 原廠的 new Movements(bot) 會挖開擋路的方塊、拿背包裡的方塊（泥土、圓石…）墊腳、疊柱子，
// 在別人的領地、農場、主人的基地走路會亂挖亂放。所以預設一律用 safeMovements：不挖、不墊方塊、不疊柱子。
// 只有挖礦模式（mining.js）要挖，才另外用原廠設定；rtp 到荒野的破壞方塊任務用 applyWild（可以挖、墊，但避開虛空和岩漿）。
const { Movements } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');

const WILD_CONFIG = {
    voidCheckDepth: 8,   // 要挖的方塊底下這麼多格內都沒有實心方塊 → 挖了會開出通往虛空（或深坑）的洞，不挖
    lavaCheckDepth: 2,   // 底下這麼多格內有岩漿不挖（pathfinder 自己只檢查上面和四周的液體）
    // 墊腳可以用的方塊：原廠的泥土、圓石，加上破壞任務常挖到的
    scaffolding: ['dirt', 'cobblestone', 'netherrack', 'end_stone', 'cobbled_deepslate', 'stone']
};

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

const isLava = (block) => Boolean(block) && /lava/.test(block.name);
const isSolid = (block) => Boolean(block) && block.boundingBox === 'block';

/**
 * 在 pos 挖掉方塊危不危險：底下 lavaCheckDepth 格內有岩漿，或底下 voidCheckDepth 格內都沒有實心方塊（虛空、深坑）。
 * 區塊沒載入（blockAt 是 null）也當危險。回傳原因，安全回傳 null。
 */
function breakDanger(bot, pos) {
    for (let dy = 1; dy <= WILD_CONFIG.lavaCheckDepth; dy++) {
        if (isLava(bot.blockAt(pos.offset(0, -dy, 0)))) return '底下有岩漿';
    }
    for (let dy = 1; dy <= WILD_CONFIG.voidCheckDepth; dy++) {
        const below = bot.blockAt(pos.offset(0, -dy, 0));
        if (!below) return '底下區塊沒載入';
        if (isSolid(below)) return null;
    }
    return `底下 ${WILD_CONFIG.voidCheckDepth} 格都是空的（虛空或深坑）`;
}

/** 旁邊（上下四周）貼著岩漿：挖了岩漿會流出來。 */
function touchesLava(bot, pos) {
    return [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]].some(([dx, dy, dz]) => isLava(bot.blockAt(pos.offset(dx, dy, dz))));
}

/**
 * 荒野走法（rtp 去搞破壞的任務用）：可以挖開擋路的方塊、拿方塊墊腳、疊柱子，
 * 但不挖會開出虛空洞或底下有岩漿的方塊，不跑酷跳（lag 時跳過虛空縫隙會掉下去）。直接改 movements 並回傳它。
 */
function applyWild(movements, bot) {
    movements.canDig = true;
    movements.allow1by1towers = true;
    movements.allowParkour = false;
    movements.scafoldingBlocks = WILD_CONFIG.scaffolding
        .map((name) => bot.registry.itemsByName[name])
        .filter(Boolean)
        .map((item) => item.id);
    movements.exclusionAreasBreak.push((block) => (block && block.position && breakDanger(bot, block.position) ? 100 : 0));
    return movements;
}

module.exports = { safeMovements, isSafe, applyWild, breakDanger, touchesLava, WILD_CONFIG };
