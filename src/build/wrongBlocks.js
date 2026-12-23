// 蓋錯的格子：藍圖要 A、現場卻是別的方塊 B（不是空氣）。BOT 不拆，只報座標給主人去修。
// 私訊 bp wrong 看最近的幾格；全部印在小黑窗。bp check 和全部蓋結束時也會提醒有幾格。
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { displayName } = require('./blockNames');

const WRONG_CONFIG = {
    replyCount: 10,  // 私訊列出最近的幾格（太長會被截成精簡版）
    logLimit: 300    // 小黑窗最多印幾格（位置整個對錯時可能上千格）
};

const FACING_NAMES = { north: '北', south: '南', east: '東', west: '西' };

/**
 * 藍圖裡每一格跟現場比：現場是空氣的不算（那是還沒蓋），沒載入的另外算。
 * 中繼器方塊對了但方向不對也算蓋錯（BOT 不會轉方向）。
 * @returns {{wrong: {pos, want: string, current: string, facing?: {now: string, want: string}}[], unloaded: number}}
 */
function surveyWrongBlocks(bot, bp) {
    const wrong = [];
    let unloaded = 0;
    for (const target of bp.blocks.values()) {
        const block = bot.blockAt(target.pos);
        if (!block) {
            unloaded += 1;
            continue;
        }
        if (AIR_NAMES.has(block.name)) continue;
        if (block.name !== target.name) {
            wrong.push({ pos: target.pos, want: target.name, current: block.name });
            continue;
        }
        const wantFacing = target.name === 'repeater' && target.props && target.props.facing;
        if (wantFacing) {
            const now = worldProps(block).facing;
            if (now && now !== wantFacing) wrong.push({ pos: target.pos, want: target.name, current: block.name, facing: { now, want: wantFacing } });
        }
    }
    return { wrong, unloaded };
}

/** 由近到遠（離 BOT）。 */
function sortByDistance(bot, wrong) {
    const p = bot.entity && bot.entity.position;
    if (!p) return [...wrong];
    const d = (w) => (w.pos.x + 0.5 - p.x) ** 2 + (w.pos.y + 0.5 - p.y) ** 2 + (w.pos.z + 0.5 - p.z) ** 2;
    return [...wrong].sort((a, b) => d(a) - d(b));
}

const posText = (pos) => `(${pos.x},${pos.y},${pos.z})`;

/** 私訊用的短格式：(1,2,3)要音階盒是石頭、(4,5,6)中繼器朝北要朝東 */
function shortText(w) {
    if (w.facing) return `${posText(w.pos)}${displayName(w.want)}朝${FACING_NAMES[w.facing.now] || w.facing.now}要朝${FACING_NAMES[w.facing.want] || w.facing.want}`;
    return `${posText(w.pos)}要${displayName(w.want)}是${displayName(w.current)}`;
}

/** 小黑窗用的完整格式。 */
function longText(w) {
    if (w.facing) return `${posText(w.pos)}：${displayName(w.want)}方向是 ${w.facing.now}，要 ${w.facing.want}`;
    return `${posText(w.pos)}：要 ${displayName(w.want)}（${w.want}），現在是 ${displayName(w.current)}（${w.current}）`;
}

/**
 * bp wrong：比對、把全部印在小黑窗、回傳給主人的那一句（最近的 replyCount 格）。
 * @returns {{count: number, text: string}}
 */
function reportWrongBlocks(bot, bp) {
    const { wrong, unloaded } = surveyWrongBlocks(bot, bp);
    const unloadedText = unloaded > 0 ? `（另有 ${unloaded} 格沒載入，沒比到）` : '';
    if (wrong.length === 0) {
        console.log(`🧱 [建築] bp wrong：沒有蓋錯的格子${unloadedText}`);
        return { count: 0, text: `🧱 沒有蓋錯的格子${unloadedText}。` };
    }
    const sorted = sortByDistance(bot, wrong);
    console.log(`🧱 [建築] bp wrong：蓋錯 ${sorted.length} 格${unloadedText}，由近到遠：`);
    for (const w of sorted.slice(0, WRONG_CONFIG.logLimit)) console.log(`  🧱 ${longText(w)}`);
    if (sorted.length > WRONG_CONFIG.logLimit) console.log(`  …還有 ${sorted.length - WRONG_CONFIG.logLimit} 格沒印`);
    const shown = sorted.slice(0, WRONG_CONFIG.replyCount);
    const more = sorted.length > shown.length ? `（全部印在小黑窗）` : '';
    return { count: sorted.length, text: `🧱 蓋錯 ${sorted.length} 格${more}${unloadedText}，最近的：${shown.map(shortText).join('、')}` };
}

/** 給 bp check、全部蓋結束用的提醒；沒蓋錯回空字串。 */
function wrongHint(count) {
    return count > 0 ? `蓋錯 ${count} 格（BOT 不拆，私訊 bp wrong 看座標）` : '';
}

module.exports = { WRONG_CONFIG, surveyWrongBlocks, reportWrongBlocks, wrongHint, shortText, longText };
