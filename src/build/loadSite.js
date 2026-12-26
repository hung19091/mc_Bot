// 藍圖太大、一部分區塊沒載入（離 BOT 超過伺服器的視距）時，飛過去讓它載入再比對（bp check、bp wrong 用）。
// 飛離的區塊會被伺服器卸載，所以每到一個地方就把藍圖格子「現場是什麼」先記下來（快照），
// 全部記到（或飛不過去）後，用快照當現場比對：比對的程式照舊呼叫 bot.blockAt，只是讀的是快照。
// 飛在藍圖最高點上方，開了瞬移（config.BLINK）就一 tick 跳好幾格，不然照原版速度飛。
const { Vec3 } = require('vec3');
const { beginHover, endHover, flyRoute } = require('./hover');
const { canFly } = require('../task/flight');
const { sleep } = require('../core/utils');

const cellKey = (pos) => `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;

const LOAD_SITE_CONFIG = {
    maxHops: 20,       // 最多飛幾趟
    aboveTop: 4,       // 飛在藍圖最高點上方幾格
    settleMs: 1500,    // 飛到後等區塊送完
    maxStuckHops: 2    // 連續幾趟都沒多記到格子就放棄
};

/** 藍圖每一格現在載入了就記下來。回傳這次新記到幾格。 */
function capture(bot, bp, snapshot) {
    let added = 0;
    for (const target of bp.blocks.values()) {
        const key = cellKey(target.pos);
        if (snapshot.has(key)) continue;
        const block = bot.blockAt(target.pos);
        if (!block) continue;
        snapshot.set(key, block);
        added += 1;
    }
    return added;
}

/** 還沒記到的格子裡，水平離 BOT 最近的那格。 */
function nearestMissing(bot, bp, snapshot) {
    const p = bot.entity.position;
    let best = null;
    let bestDistance = Infinity;
    for (const target of bp.blocks.values()) {
        if (snapshot.has(cellKey(target.pos))) continue;
        const d = (target.pos.x + 0.5 - p.x) ** 2 + (target.pos.z + 0.5 - p.z) ** 2;
        if (d < bestDistance) {
            best = target;
            bestDistance = d;
        }
    }
    return best;
}

/**
 * 讀快照當現場的 bot：比對程式（surveyWrongBlocks、surveyShortage、inspect）只認 bot.blockAt，換成讀快照，
 * 快照沒有的格子（藍圖外，或最後還是沒載入）照舊問 bot。
 */
function snapshotView(bot, snapshot) {
    const view = Object.create(bot);
    view.blockAt = (pos) => {
        const key = cellKey(pos);
        return snapshot.has(key) ? snapshot.get(key) : bot.blockAt(pos);
    };
    return view;
}

/**
 * 藍圖格子全部載入過一次：還有沒載入的就飛過去（一次一個地方，直到那格載入），每到一處記下快照。
 * @param {{say?: (text: string) => void, deps?: object}} [options] deps：測試用（換掉飛行、等待）
 * @returns {Promise<{view: any, flown: number, unloaded: number, reason?: string}>}
 *   view：比對時當 bot 用；unloaded：最後還是沒記到的格子數
 */
async function loadWholeSite(bot, bp, isActive, { say = () => {}, deps = {} } = {}) {
    const fly = deps.flyRoute || flyRoute;
    const hover = deps.beginHover || beginHover;
    const land = deps.endHover || endHover;
    const flyable = deps.canFly || canFly;
    const wait = deps.sleep || sleep;

    const snapshot = new Map();
    capture(bot, bp, snapshot);
    const total = bp.blocks.size;
    const missing = () => total - snapshot.size;
    if (missing() === 0) return { view: snapshotView(bot, snapshot), flown: 0, unloaded: 0 };

    if (!flyable(bot) || !hover(bot)) {
        return { view: snapshotView(bot, snapshot), flown: 0, unloaded: missing(), reason: '伺服器現在不准飛，沒辦法飛過去載入' };
    }
    say(`🛫 藍圖有 ${missing()} 格沒載入，飛過去載入再比對（最多 ${LOAD_SITE_CONFIG.maxHops} 趟）`);
    let flown = 0;
    let stuck = 0;
    let reason;
    try {
        while (missing() > 0 && flown < LOAD_SITE_CONFIG.maxHops && isActive()) {
            const target = nearestMissing(bot, bp, snapshot);
            const here = bot.entity.position;
            const cruiseY = Math.max(bp.max.y + LOAD_SITE_CONFIG.aboveTop, Math.floor(here.y));
            const over = new Vec3(target.pos.x + 0.5, cruiseY, target.pos.z + 0.5);
            // 飛到那格載入就停（不用真的飛到正上方）
            const flying = () => isActive() && !bot.blockAt(target.pos);
            const before = missing();
            const result = await fly(bot, [new Vec3(here.x, cruiseY, here.z), over], flying);
            flown += 1;
            if (!isActive()) break;
            await wait(LOAD_SITE_CONFIG.settleMs);
            capture(bot, bp, snapshot);
            const p = bot.entity.position;
            console.log(`🛫 [建築] 載入藍圖第 ${flown} 趟：飛到 (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})，記到 ${before - missing()} 格，還剩 ${missing()} 格${result.ok || !bot.blockAt(target.pos) ? '' : `（${result.reason}）`}`);
            if (missing() < before) {
                stuck = 0;
                continue;
            }
            stuck += 1;
            if (stuck >= LOAD_SITE_CONFIG.maxStuckHops) {
                reason = `飛了還是載入不了（${result.reason || '區塊沒送來'}）`;
                break;
            }
        }
        if (missing() > 0 && !reason && flown >= LOAD_SITE_CONFIG.maxHops) reason = `飛了 ${flown} 趟還沒載完`;
    } finally {
        await land(bot);
    }
    return { view: snapshotView(bot, snapshot), flown, unloaded: missing(), reason };
}

module.exports = { loadWholeSite, snapshotView, capture, nearestMissing, LOAD_SITE_CONFIG };
