// 拿藍圖跟現場比對：只看不動。用來確認位置有沒有對齊，以及接手蓋到一半的建築時還差哪些格。
const { AIR_NAMES } = require('./placement');

// 拿來當放置依靠的方塊如果是這些，右鍵會打開或觸發它，而不是放方塊
const INTERACTIVE_BLOCKS = new Set([
    'note_block', 'chest', 'trapped_chest', 'barrel', 'crafting_table', 'furnace', 'hopper', 'dispenser', 'dropper', 'crafter',
    'repeater', 'comparator', 'lever', 'stone_button', 'oak_button', 'oak_door', 'oak_trapdoor', 'oak_fence_gate'
]);

/** 世界方塊的狀態值統一轉成字串，方便跟藍圖比（藍圖裡全是字串）。 */
function worldProps(block) {
    const props = typeof block.getProperties === 'function' ? block.getProperties() : (block.props || {});
    return Object.fromEntries(Object.entries(props).map(([key, value]) => [key, String(value)]));
}

/**
 * 全部方塊的對齊程度：只比方塊種類（不比方向等狀態），沒載入的區塊不算。
 * occupied：現場不是空氣的格數。位置對錯時 matched／occupied 會很低，蓋之前先看這個（空氣是還沒蓋，不代表位置錯）。
 */
function surveyAlignment(bot, bp) {
    let checked = 0;
    let matched = 0;
    let occupied = 0;
    let unloaded = 0;
    for (const target of bp.blocks.values()) {
        const block = bot.blockAt(target.pos);
        if (!block) {
            unloaded += 1;
            continue;
        }
        checked += 1;
        if (!AIR_NAMES.has(block.name)) occupied += 1;
        if (block.name === target.name) matched += 1;
    }
    return { checked, matched, occupied, unloaded };
}

// 地形本來就到處都有的方塊：找整體錯位時不算（只看漏斗、箱子、中繼器這類現場不會剛好有的）
const COMMON_BLOCKS = new Set([
    'stone', 'cobblestone', 'dirt', 'grass_block', 'coarse_dirt', 'deepslate', 'cobbled_deepslate', 'tuff', 'granite', 'diorite',
    'andesite', 'gravel', 'sand', 'sandstone', 'netherrack', 'end_stone', 'water', 'lava', 'bedrock', 'glass', 'short_grass', 'tall_grass'
]);

const OFFSET_CONFIG = {
    rangeY: 8,          // 上下各試幾格
    rangeXZ: 2,         // 東西、南北各試幾格
    maxSample: 400,     // 藍圖很大時最多拿幾格來比（照順序平均取）
    minMatched: 8,      // 平移後至少這麼多格對得上才算數
    factor: 2           // 而且要比原位多一倍以上（再加 minMatched）
};

/**
 * 現場的建築是不是整個跟藍圖錯開了（例如 Litematica 的投影存檔是舊的：在遊戲裡移動投影後還沒離開伺服器或換維度，
 * 設定檔沒寫入，BOT 讀到舊位置）。只看不常見的方塊，試著把藍圖平移，平移後明顯對得比較多就回報差多少。
 * @returns {{dx: number, dy: number, dz: number, matched: number, base: number}|null} 沒有錯開回傳 null
 */
function surveyOffset(bot, bp, options = {}) {
    const settings = { ...OFFSET_CONFIG, ...options };
    const all = [...bp.blocks.values()].filter((t) => !COMMON_BLOCKS.has(t.name));
    if (all.length === 0) return null;
    const step = Math.max(1, Math.ceil(all.length / settings.maxSample));
    const sample = all.filter((_, i) => i % step === 0);
    const count = (dx, dy, dz) => {
        let n = 0;
        for (const t of sample) {
            const block = bot.blockAt(t.pos.offset(dx, dy, dz));
            if (block && block.name === t.name) n += 1;
        }
        return n;
    };
    const base = count(0, 0, 0);
    let best = null;
    for (let dy = -settings.rangeY; dy <= settings.rangeY; dy++) {
        for (let dx = -settings.rangeXZ; dx <= settings.rangeXZ; dx++) {
            for (let dz = -settings.rangeXZ; dz <= settings.rangeXZ; dz++) {
                if (dx === 0 && dy === 0 && dz === 0) continue;
                const matched = count(dx, dy, dz);
                if (!best || matched > best.matched || (matched === best.matched && Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < Math.abs(best.dx) + Math.abs(best.dy) + Math.abs(best.dz))) {
                    best = { dx, dy, dz, matched };
                }
            }
        }
    }
    if (!best || best.matched < settings.minMatched || best.matched < base * settings.factor + settings.minMatched) return null;
    return { ...best, base };
}

// 剛登入時伺服器送來的地底方塊可能全是石頭（真的方塊傳送一次重新收區塊才看得到）
const HIDDEN_AS = new Set(['stone', 'deepslate', 'tuff', 'dirt', 'netherrack', 'end_stone']);

/**
 * 現場看起來還沒收到真的方塊：藍圖裡漏斗、中繼器、箱子這類不常見的方塊一個都沒對上，而且八成以上現場是石頭。
 * 12/31 22:29、22:30 重開 BOT 後兩次比對：石頭全吻合、其他 233 格全是「蓋錯」；用 /homes 傳送一次後吻合 423/541。
 * @returns {boolean}
 */
function looksHidden(bot, bp, { minSample = 20, ratio = 0.8 } = {}) {
    let checked = 0;
    let matched = 0;
    let asStone = 0;
    for (const t of bp.blocks.values()) {
        if (COMMON_BLOCKS.has(t.name)) continue;
        const block = bot.blockAt(t.pos);
        if (!block) continue;
        checked += 1;
        if (block.name === t.name) matched += 1;
        else if (HIDDEN_AS.has(block.name)) asStone += 1;
    }
    return checked >= minSample && matched === 0 && asStone >= checked * ratio;
}

/** 錯位說成人話：「高 3 格、偏東 1 格」。 */
function describeOffset({ dx, dy, dz }) {
    const parts = [];
    if (dy) parts.push(dy > 0 ? `高 ${dy} 格` : `低 ${-dy} 格`);
    if (dx) parts.push(dx > 0 ? `偏東 ${dx} 格` : `偏西 ${-dx} 格`);
    if (dz) parts.push(dz > 0 ? `偏南 ${dz} 格` : `偏北 ${-dz} 格`);
    return parts.join('、');
}

/** pos 底下那格是空氣（還沒蓋）。 */
function isAirBelow(bot, pos) {
    const below = bot.blockAt(pos.offset(0, -1, 0));
    return Boolean(below) && AIR_NAMES.has(below.name);
}

/**
 * 藍圖裡每個音階盒在現場的狀況。
 *   ok：方塊、樂器、音高都對（懸空的只看音高）
 *   retune：音階盒在、樂器對（或懸空），音高不對 → 調音
 *   wrongInstrument：音階盒在，但底下的方塊不對（樂器是看底下的方塊決定）
 *   placeable：現場是空氣，底下的方塊跟藍圖一樣 → 可以放
 *   floating：現場是空氣，底下也是空氣（還沒蓋）→ 可以懸空放。樂器暫時是 harp，
 *             之後底下的方塊蓋上去，原版會自動把樂器更新成對的（音高保留）
 *   noBase：現場是空氣，但底下是別的方塊（放了樂器會錯，BOT 不拆）
 *   blocked：現場有別的方塊（BOT 不拆）
 *   unloaded：區塊沒載入
 */
function surveyNoteBlocks(bot, bp) {
    const result = { total: 0, ok: [], retune: [], wrongInstrument: [], placeable: [], floating: [], noBase: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== 'note_block') continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) {
            result.unloaded.push(target);
            continue;
        }
        if (block.name === 'note_block') {
            const props = worldProps(block);
            // 懸空放的（底下還是空氣）樂器暫時不對是正常的，只看音高
            const pending = isAirBelow(bot, target.pos);
            if (!pending && props.instrument !== target.props.instrument) result.wrongInstrument.push({ ...target, current: props });
            else if (props.note !== target.props.note) result.retune.push({ ...target, current: props });
            else result.ok.push(target);
            continue;
        }
        if (!AIR_NAMES.has(block.name)) {
            result.blocked.push({ ...target, current: block.name });
            continue;
        }
        const below = bot.blockAt(target.pos.offset(0, -1, 0));
        const plannedBelow = bp.at(target.pos.x, target.pos.y - 1, target.pos.z);
        if (isAirBelow(bot, target.pos)) {
            result.floating.push(target);
            continue;
        }
        const baseOk = below && plannedBelow && below.name === plannedBelow.name && !INTERACTIVE_BLOCKS.has(below.name);
        (baseOk ? result.placeable : result.noBase).push(target);
    }
    return result;
}

function describeNoteSurvey(s) {
    return `音階盒 ${s.total} 個：正確 ${s.ok.length}、要調音 ${s.retune.length}、可以放 ${s.placeable.length}、`
        + `懸空（底下還沒蓋）${s.floating.length}、底下方塊不對 ${s.noBase.length}、樂器不對 ${s.wrongInstrument.length}、被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

module.exports = { surveyAlignment, surveyOffset, looksHidden, describeOffset, OFFSET_CONFIG, surveyNoteBlocks, describeNoteSurvey, worldProps, isAirBelow, INTERACTIVE_BLOCKS };
