// 告示牌箱子：依告示牌文字找到相鄰箱子，安全地走過去並打開。storage 與 supplies 共用。
const { goals } = require('mineflayer-pathfinder');
const { SIGN_OWNER } = require('./config');
const { withTimeout, haltBot, errorMessage } = require('./utils');

const SIGN_CHEST_CONFIG = {
    signSearchDistance: 16,
    signSearchCount: 20,
    navigationTimeoutMs: 15000
};

const CHEST_BLOCK_NAMES = new Set(['chest', 'trapped_chest']);

/**
 * 讀取告示牌正反面文字。
 * @param {any} block
 * @returns {string}
 */
function getSignText(block) {
    if (!block) {
        return '';
    }
    if (typeof block.getSignText === 'function') {
        return block.getSignText().filter(Boolean).join(' ');
    }
    return block.signText || '';
}

function findAdjacentChest(bot, pos) {
    const neighbours = [
        pos.offset(1, 0, 0), pos.offset(-1, 0, 0),
        pos.offset(0, 1, 0), pos.offset(0, -1, 0),
        pos.offset(0, 0, 1), pos.offset(0, 0, -1)
    ];
    for (const neighbour of neighbours) {
        const block = bot.blockAt(neighbour);
        if (block && CHEST_BLOCK_NAMES.has(block.name)) {
            return block;
        }
    }
    return null;
}

/**
 * 在附近尋找寫有擁有者與關鍵字的告示牌，回傳它旁邊的箱子。
 * @param {import('mineflayer').Bot} bot
 * @param {string} keyword
 * @returns {{chest: any|null, reason?: string}}
 */
function findSignChest(bot, keyword) {
    const signIds = bot.registry.blocksArray
        .filter((block) => block.name.includes('sign'))
        .map((block) => block.id);

    const signPositions = bot.findBlocks({
        matching: signIds,
        maxDistance: SIGN_CHEST_CONFIG.signSearchDistance,
        count: SIGN_CHEST_CONFIG.signSearchCount
    });

    let matchedSign = false;
    for (const pos of signPositions) {
        const text = getSignText(bot.blockAt(pos));
        if (!text.includes(SIGN_OWNER) || !text.includes(keyword)) {
            continue;
        }

        matchedSign = true;
        const chest = findAdjacentChest(bot, pos);
        if (chest) {
            console.log(`🎯 [告示牌] 找到「${keyword}」箱子，告示牌座標: ${pos}`);
            return { chest };
        }
    }

    const reason = matchedSign
        ? `找到「${keyword}」告示牌，但旁邊沒有箱子`
        : `附近找不到「${SIGN_OWNER} ${keyword}」告示牌`;
    return { chest: null, reason };
}

/**
 * 走到箱子可互動的距離後開箱。尋路期間禁止挖掘與放置方塊，避免破壞基地。
 * 尋路失敗仍會直接嘗試開箱一次。
 * @param {import('mineflayer').Bot} bot
 * @param {any} chestBlock
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<any|null>} 開啟的箱子視窗，失敗或取消時為 null
 */
async function openChestNearby(bot, chestBlock, isCancelled = () => false) {
    const movements = bot.pathfinder.movements;
    const saved = movements && {
        canDig: movements.canDig,
        allow1by1towers: movements.allow1by1towers,
        scafoldingBlocks: movements.scafoldingBlocks
    };

    try {
        if (movements) {
            movements.canDig = false;
            movements.allow1by1towers = false;
            movements.scafoldingBlocks = [];
        }
        haltBot(bot);
        await withTimeout(
            bot.pathfinder.goto(new goals.GoalLookAtBlock(chestBlock.position, bot.world)),
            SIGN_CHEST_CONFIG.navigationTimeoutMs,
            'NavigationTimeout'
        );
    } catch (err) {
        if (isCancelled()) {
            return null;
        }
        console.log(`⚠️ [告示牌] 走向箱子失敗，直接嘗試開箱：${errorMessage(err)}`);
    } finally {
        haltBot(bot);
        if (movements) {
            Object.assign(movements, saved);
        }
    }

    if (isCancelled()) {
        return null;
    }

    try {
        return await bot.openChest(chestBlock);
    } catch (err) {
        console.log(`❌ [告示牌] 無法開啟箱子：${errorMessage(err)}`);
        return null;
    }
}

module.exports = { getSignText, findSignChest, openChestNearby };
