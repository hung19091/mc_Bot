// 蓋錯的格子：藍圖要 A、現場卻是別的方塊 B（不是空氣）。BOT 不拆，只報座標給主人去修。
// 私訊 bp wrong 看最近的幾格；全部印在小黑窗。bp check 和全部蓋結束時也會提醒有幾格。
// bp check 另外列出每種方塊還缺幾個（還沒蓋＋蓋錯要換的），方便去材料站補貨。
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { displayName, isBuildable, isAttachedBlock, shapedKind, countsAsBuilt, isCreativeOnly } = require('./blockNames');
const { stateDifferences } = require('./attachedBlock');
const { shapedDifferences, isDoorTop } = require('./shapedBlock');

const WRONG_CONFIG = {
    replyCount: 10,  // 私訊列出最近的幾格（太長會被截成精簡版）
    logLimit: 300,   // 小黑窗最多印幾格（位置整個對錯時可能上千格）
    staleRatio: 0.3  // 沒有蓋錯、吻合不到這個比例時，提醒主人投影可能動過還沒存檔
};

const FACING_NAMES = { north: '北', south: '南', east: '東', west: '西' };

/**
 * 藍圖裡每一格跟現場比：現場是空氣的不算（那是還沒蓋），沒載入的另外算。
 * 中繼器、比較器、火把、梯子、拉桿、按鈕、箱子方塊對了但方向不對（鐵軌形狀不對）也算蓋錯（BOT 不會轉方向）。
 * @returns {{wrong: {pos, want: string, current: string, facing?: {now: string, want: string}, state?: {key: string, now: string, want: string}}[], unloaded: number}}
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
        if (isDoorTop(target) && block.name === target.name) continue; // 門的上下半只列一次
        if (block.name !== target.name) {
            if (countsAsBuilt(target.name, block.name)) continue;
            wrong.push({ pos: target.pos, want: target.name, current: block.name });
            continue;
        }
        const wantFacing = (target.name === 'repeater' || target.name === 'comparator') && target.props && target.props.facing;
        if (wantFacing) {
            const now = worldProps(block).facing;
            if (now && now !== wantFacing) wrong.push({ pos: target.pos, want: target.name, current: block.name, facing: { now, want: wantFacing } });
            continue;
        }
        if (isAttachedBlock(target.name) || shapedKind(target.name)) {
            const diff = (isAttachedBlock(target.name) ? stateDifferences : shapedDifferences)(block, target)[0];
            if (!diff) continue;
            const entry = { pos: target.pos, want: target.name, current: block.name };
            if (diff.key === 'facing') entry.facing = { now: diff.now, want: diff.want };
            else entry.state = diff;
            wrong.push(entry);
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

/** 私訊用的短格式：(1,2,3)藍圖是音階盒（現在是石頭）、(4,5,6)藍圖是中繼器朝東（現在朝北） */
function shortText(w) {
    if (w.state) return `${posText(w.pos)}藍圖是${displayName(w.want)} ${w.state.key}=${w.state.want}（現在是 ${w.state.now}）`;
    if (w.facing) return `${posText(w.pos)}藍圖是${displayName(w.want)}朝${FACING_NAMES[w.facing.want] || w.facing.want}（現在朝${FACING_NAMES[w.facing.now] || w.facing.now}）`;
    return `${posText(w.pos)}藍圖是${displayName(w.want)}（現在是${displayName(w.current)}）`;
}

/** 小黑窗用的完整格式。 */
function longText(w) {
    if (w.state) return `${posText(w.pos)}：藍圖是 ${displayName(w.want)} ${w.state.key}=${w.state.want}（現在是 ${w.state.now}）`;
    if (w.facing) return `${posText(w.pos)}：藍圖是 ${displayName(w.want)} 朝 ${w.facing.want}（現在朝 ${w.facing.now}）`;
    return `${posText(w.pos)}：藍圖是 ${displayName(w.want)} ${w.want}（現在是 ${displayName(w.current)} ${w.current}）`;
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

/**
 * bp check 用：藍圖裡每種方塊現場還缺幾個（不限 BOT 會不會放），讓主人知道要補哪些貨。
 *   missing：現場是空氣（還沒蓋）；wrong：現場是別的方塊（拆掉後要換成這種）
 * 中繼器只是方向不對不算缺（不用多拿材料）。多的排前面。
 * creative：生存拿不到的（屏障、光源…），只標出來，不叫主人補貨。
 * @returns {{list: {block: string, missing: number, wrong: number, buildable: boolean, creative: boolean}[], unloaded: number}}
 */
function surveyShortage(bot, bp) {
    const byBlock = new Map();
    let unloaded = 0;
    for (const target of bp.blocks.values()) {
        const block = bot.blockAt(target.pos);
        if (!block) {
            unloaded += 1;
            continue;
        }
        const flowing = target.name === 'water' && block.name === 'water' && String(worldProps(block).level ?? '0') !== '0'; // 要水源、現場是流動的水
        if ((countsAsBuilt(target.name, block.name) && !flowing) || isDoorTop(target)) continue; // 門一個物品蓋兩格
        if (!byBlock.has(target.name)) byBlock.set(target.name, { block: target.name, missing: 0, wrong: 0, buildable: isBuildable(target.name), creative: isCreativeOnly(target.name) });
        const entry = byBlock.get(target.name);
        if (AIR_NAMES.has(block.name) || flowing) entry.missing += 1;
        else entry.wrong += 1;
    }
    const total = (e) => e.missing + e.wrong;
    const list = [...byBlock.values()].sort((a, b) => total(b) - total(a) || a.block.localeCompare(b.block));
    return { list, unloaded };
}

/** 一種方塊的短格式：鵝卵石 12、音階盒 7（蓋錯 6）；BOT 不會放的後面寫「要你蓋」（遊戲聊天顯示不出 emoji，也不會被看成整串都不會放） */
function shortageItemText(e) {
    const notes = [e.wrong > 0 ? `蓋錯 ${e.wrong}` : '', e.block === 'water' ? '要單獨指定 bp build 水源' : (e.creative ? '生存拿不到' : (e.buildable ? '' : '要你蓋'))].filter(Boolean);
    return `${displayName(e.block)} ${e.missing + e.wrong}${notes.length ? `（${notes.join('，')}）` : ''}`;
}

/**
 * bp check 的「還缺什麼」：全部印在小黑窗，回傳要私訊的幾則（每則放得進一則聊天，最多 maxMessages 則）。
 * @returns {string[]}
 */
function describeShortage({ list, unloaded }, { maxChars = 200, maxMessages = 3 } = {}) {
    const unloadedText = unloaded > 0 ? `（另有 ${unloaded} 格沒載入，沒算到）` : '';
    if (list.length === 0) {
        console.log(`📋 [建築] bp check：藍圖的方塊都蓋好了${unloadedText}`);
        return [`📋 藍圖的方塊都蓋好了，不用補貨${unloadedText}。`];
    }
    const count = list.reduce((sum, e) => sum + e.missing + e.wrong, 0);
    console.log(`📋 [建築] bp check：還缺 ${list.length} 種、共 ${count} 個${unloadedText}：`);
    for (const e of list) {
        console.log(`  📋 ${displayName(e.block)}（${e.block}）：缺 ${e.missing + e.wrong}｜還沒蓋 ${e.missing}、蓋錯 ${e.wrong}${e.block === 'water' ? '｜💧 全部蓋不倒水，要單獨指定 bp build 水源（材料是水桶）' : (e.creative ? '｜⛔ 生存拿不到（創造模式方塊），BOT 不放' : (e.buildable ? '' : '｜🙋 BOT 不會放，要你蓋'))}`);
    }
    const messages = [];
    let current = `📋 還缺 ${list.length} 種、共 ${count} 個${unloadedText}：`;
    let rest = list.length;
    for (const e of list) {
        const item = shortageItemText(e);
        const next = current.endsWith('：') ? current + item : `${current}、${item}`;
        if (next.length <= maxChars) {
            current = next;
            rest -= 1;
            continue;
        }
        if (messages.length + 1 >= maxMessages) break;
        messages.push(current);
        current = `📋 （續）${item}`;
        rest -= 1;
    }
    if (rest > 0) current += `…還有 ${rest} 種（看小黑窗）`;
    messages.push(current);
    return messages;
}

/** 給 bp check、全部蓋結束用的提醒；沒蓋錯回空字串。 */
function wrongHint(count) {
    return count > 0 ? `蓋錯 ${count} 格（BOT 不拆，私訊 bp wrong 看座標）` : '';
}

/** Litematica 設定檔什麼時候存的（說給主人看）。 */
function savedAtText(bp) {
    const at = bp && bp.placement && bp.placement.savedAt;
    return at instanceof Date ? at.toLocaleString('zh-TW', { hour12: false }) : '?';
}

/**
 * 沒有蓋錯、進度又很低時提醒：遊戲裡動過投影（移動、換藍圖）還沒換維度或重登，Litematica 不會存檔，BOT 讀到的是舊位置。
 * 1/2 00:09 刷怪塔 v4：主人移過投影沒換分流，BOT 照 1/1 23:46 存的舊位置蓋，bp wrong 卻說沒有蓋錯。
 * @param {number} ratio 全部方塊的吻合比例（0～1）
 */
function staleHint(bp, ratio, wrongCount = 0) {
    if (wrongCount > 0 || !(ratio < WRONG_CONFIG.staleRatio)) return '';
    return `⚠️ 進度很低（吻合 ${Math.round(ratio * 100)}%）。在遊戲裡動過投影（移動、換藍圖）又還沒換維度或重登的話，BOT 讀到的是舊位置`
        + `（投影設定檔存於 ${savedAtText(bp)}）：先去別的維度再回來（或重登），再 bp load`;
}

module.exports = { WRONG_CONFIG, staleHint, savedAtText, surveyWrongBlocks, reportWrongBlocks, wrongHint, shortText, longText, surveyShortage, describeShortage };
