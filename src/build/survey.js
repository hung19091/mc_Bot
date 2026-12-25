// 拿藍圖跟現場比對：只看不動。用來確認位置有沒有對齊，以及接手蓋到一半的建築時還差哪些格。
const { AIR_NAMES } = require('./placement');

// 拿來當放置依靠的方塊如果是這些，右鍵會打開或觸發它，而不是放方塊
const INTERACTIVE_BLOCKS = new Set([
    'note_block', 'chest', 'trapped_chest', 'barrel', 'crafting_table', 'furnace', 'hopper', 'dispenser', 'dropper',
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

module.exports = { surveyAlignment, surveyNoteBlocks, describeNoteSurvey, worldProps, isAirBelow, INTERACTIVE_BLOCKS };
