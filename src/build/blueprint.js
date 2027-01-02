// 藍圖 = .litematic 的內容 + Litematica 擺放設定 → 每一格的世界座標與方塊。
const path = require('path');
const { Vec3 } = require('vec3');
const { readLitematic, forEachBlock, signLines } = require('./litematic');
const { AIR_NAMES, toWorldPos, listPlacements, pickPlacement } = require('./placement');
const { originalSchematic } = require('./litematicEdit');

const posKey = (x, y, z) => `${x},${y},${z}`;

// 不用蓋的方塊：活塞頭（活塞通電伸出就會自己出現）、移動中的活塞。也不算缺、不算蓋錯
const AUTO_BLOCKS = new Set(['piston_head', 'moving_piston']);

/**
 * 依擺放設定把藍圖展開成世界座標。只記非空氣的格子。
 * @returns {{blocks: Map<string, {pos: Vec3, name: string, props: Object}>, min: Vec3, max: Vec3}}
 */
function expandBlueprint(schematic, placement) {
    const blocks = new Map();
    let min = null;
    let max = null;
    for (const region of schematic.regions) {
        const sub = placement.subs.find((s) => s.name === region.name)
            || { pos: region.position, rotation: 'NONE', mirror: 'NONE', enabled: true };
        if (!sub.enabled) continue;
        const texts = new Map((region.tiles || []).map((t) => [posKey(t.x, t.y, t.z), signLines(t)]).filter(([, lines]) => lines));
        forEachBlock(region, (x, y, z, state) => {
            const w = toWorldPos({ x, y, z }, region, placement, sub);
            min = min ? new Vec3(Math.min(min.x, w.x), Math.min(min.y, w.y), Math.min(min.z, w.z)) : new Vec3(w.x, w.y, w.z);
            max = max ? new Vec3(Math.max(max.x, w.x), Math.max(max.y, w.y), Math.max(max.z, w.z)) : new Vec3(w.x, w.y, w.z);
            if (AIR_NAMES.has(state.name) || AUTO_BLOCKS.has(state.name)) return;
            // 流動的水（level 1～15）：水源倒了會自己流出來，不用蓋，也不算缺
            if (state.name === 'water' && state.props && String(state.props.level ?? '0') !== '0') return;
            const text = texts.get(posKey(x, y, z));
            blocks.set(posKey(w.x, w.y, w.z), { pos: new Vec3(w.x, w.y, w.z), name: state.name, props: state.props, ...(text ? { text } : {}) });
        });
    }
    return { blocks, min, max };
}

/**
 * 讀 Litematica 設定挑出投影，再讀藍圖檔展開。
 * @param {{configDir: string, world: string, keyword?: string, preferDimension?: string}} options
 *   preferDimension：開著的投影不只一個時，選在這個維度的（BOT 現在所在的維度）
 */
async function loadBlueprint({ configDir, world, keyword = '', preferDimension = '' }) {
    const { placement, reason, candidates } = pickPlacement(listPlacements(configDir, world), keyword, preferDimension);
    if (!placement) {
        const err = new Error(reason);
        if (candidates) err.candidates = candidates; // 不只一個：呼叫端可以到工地再挑最近的
        throw err;
    }
    return loadFromPlacement(placement);
}

/** 讀一個投影的藍圖檔、展開成世界座標。 */
async function loadFromPlacement(placement) {
    // 主人在遊戲裡投影的是「拿掉音階盒的副本」時，BOT 讀原檔（位置照投影），音階盒才知道要蓋在哪
    const original = originalSchematic(placement.schematic);
    const schematicFile = original || placement.schematic;
    const schematic = await readLitematic(schematicFile);
    const { blocks, min, max } = expandBlueprint(schematic, placement);
    const counts = {};
    for (const block of blocks.values()) counts[block.name] = (counts[block.name] || 0) + 1;
    return {
        file: path.basename(schematicFile),
        projected: original ? path.basename(placement.schematic) : null, // 遊戲裡投影的副本檔名
        placement,
        dimension: placement.dimension,
        blocks,
        min,
        max,
        counts,
        /** 藍圖在這格要放什麼；空氣或藍圖外回傳 null */
        at(x, y, z) {
            return blocks.get(posKey(x, y, z)) || null;
        }
    };
}

function describeBlueprint(bp) {
    const { origin, rotation, mirror, savedAt } = bp.placement;
    const time = savedAt.toLocaleString('zh-TW', { hour12: false });
    const projected = bp.projected ? `（遊戲裡投影的是 ${bp.projected}，BOT 照原檔蓋）` : '';
    return `${bp.file}${projected}｜${bp.dimension}｜原點 (${origin.join(', ')})｜旋轉 ${rotation}｜鏡像 ${mirror}`
        + `｜範圍 (${bp.min.x}, ${bp.min.y}, ${bp.min.z}) ~ (${bp.max.x}, ${bp.max.y}, ${bp.max.z})`
        + `｜${bp.blocks.size} 格方塊、音階盒 ${bp.counts.note_block || 0} 個｜設定檔存於 ${time}`;
}

module.exports = { loadBlueprint, loadFromPlacement, expandBlueprint, describeBlueprint, posKey };
