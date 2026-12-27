// 分類倉儲懶人設定：主人在倉儲區角落用 CORNER_BLOCK（預設綠寶石方塊）排一個 L 型，私訊 sortsetup，
// BOT 傳送過去找到 L，算出格子的起點、方向，再量可用空間決定一排幾個、幾排，記進 storage-map.json 的 layout。
//
// L 型怎麼看：
//   - 轉角那格 = 倉庫的角落；長的那一邊 = 一排大箱子延伸的方向（ROW_DIR），短的那一邊 = 一排一排往後的方向（NEXT_ROW_DIR）
//   - 箱子背對 L、正面朝 L 裡面（FACING = NEXT_ROW_DIR），BOT 站在箱子前面的走道操作
//   - L 擺在地板上（像兩道矮牆）：第一個箱子（大箱子是左半邊）在轉角斜對面那格（L 裡面）
//   - L 嵌在地板裡（把地板換成綠寶石方塊）：第一個箱子就放在轉角那格上面
const { Vec3 } = require('vec3');
const map = require('./sortMap');

const CORNER_CONFIG = {
    searchDistance: 48,   // 傳送後找 L 型方塊的範圍
    searchCount: 512,
    maxArm: 64,           // L 的一邊最多數幾格
    maxMeasure: 96        // 量可用空間最多量幾格
};

const HORIZONTAL = ['east', 'west', 'south', 'north'];
const isSolid = (block) => Boolean(block) && block.boundingBox === 'block';
const isAir = (block) => Boolean(block) && block.boundingBox === 'empty' && !/water|lava/.test(block.name);
// 已經放了箱子的倉庫（例如換一台電腦重新 sortsetup）：箱子、界伏盒佔的格子也算「可以放」，不然第一格就說放不了。
// 告示牌本來就沒有碰撞箱（isAir 成立），不用另外算
const isStorage = (block) => Boolean(block) && /^(chest|trapped_chest|barrel|(\w+_)?shulker_box)$/.test(block.name);
const fmt = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`;
const ZH_DIR = { east: '東', west: '西', south: '南', north: '北' };

/**
 * 從標記方塊的位置找出 L 型的轉角和兩條邊。
 * @param {Vec3[]} positions 所有標記方塊的位置
 * @returns {{corner: Vec3, row: string, next: string, rowLength: number, nextLength: number}|{problem: string}}
 */
function analyzeL(positions) {
    const set = new Set(positions.map((p) => p.toString()));
    const has = (p) => set.has(p.toString());
    const armLength = (p, dir) => {
        const d = map.dirVec(dir);
        let n = 0;
        while (n < CORNER_CONFIG.maxArm && has(p.plus(d.scaled(n + 1)))) n++;
        return n;
    };
    const corners = [];
    for (const p of positions) {
        const arms = HORIZONTAL.map((dir) => ({ dir, length: armLength(p, dir) })).filter((a) => a.length > 0);
        if (arms.length !== 2) continue;
        const [a, b] = arms.map((arm) => map.dirVec(arm.dir));
        if (a.x * b.x + a.z * b.z !== 0) continue; // 兩邊在一直線上：是邊的中間，不是轉角
        corners.push({ corner: p, arms });
    }
    if (corners.length === 0) {
        return { problem: positions.length === 0 ? '附近找不到標記方塊' : `找到 ${positions.length} 個標記方塊，但排不出 L 型（轉角要剛好接兩條互相垂直的邊）` };
    }
    if (corners.length > 1) return { problem: `找到 ${corners.length} 個 L 型轉角（${corners.slice(0, 4).map((c) => fmt(c.corner)).join('、')}），附近只能擺一個 L` };
    const { corner, arms } = corners[0];
    const [long, short] = [...arms].sort((x, y) => y.length - x.length);
    if (long.length === short.length) return { problem: `L 型兩邊一樣長（各 ${long.length} 格），請把「一排箱子要延伸的那一邊」排長一點` };
    return { corner, row: long.dir, next: short.dir, rowLength: long.length, nextLength: short.length };
}

/** 一格能不能放箱子那一疊：腳下實心（或下面也是箱子）、上面 layers 格是空氣或已經放好的箱子。null 代表區塊沒載入。 */
function columnFree(bot, pos, layers) {
    const cells = [pos.offset(0, -1, 0)];
    for (let i = 0; i < layers; i++) cells.push(pos.offset(0, i, 0));
    const blocks = cells.map((c) => bot.blockAt(c));
    if (blocks.some((b) => !b)) return null;
    return isSolid(blocks[0]) && blocks.slice(1).every((b) => isAir(b) || isStorage(b));
}

/** 從 origin 往 dir 數連續幾格可以放（地板實心、上面空的）。 */
function measure(bot, origin, dir, layers) {
    const d = map.dirVec(dir);
    let n = 0;
    while (n < CORNER_CONFIG.maxMeasure && columnFree(bot, origin.plus(d.scaled(n)), layers)) n++;
    return n;
}

/** 可用長度 length 格放得下幾個（每個佔 size 格：小箱子 1、大箱子兩半 2、箱子 + 前面的走道 2），每隔 spacing 一個。 */
const fitCount = (length, spacing, size = 2) => (length >= size ? Math.floor((length - size) / spacing) + 1 : 0);

/**
 * 從 L 型算出倉儲格子設定。
 * @param {object} bot 要有 blockAt
 * @param {Vec3[]} positions 標記方塊的位置
 * @param {object} s 目前的 SORT 設定（用 SPACING、ROW_SPACING、MAX_LAYERS）
 * @param {{perRow?: number, rows?: number}} [limit] 主人指定的上限
 * @returns {{layout: object, info: string}|{problem: string}}
 */
function layoutFromCorner(bot, positions, s, limit = {}) {
    const found = analyzeL(positions);
    if (found.problem) return found;
    const { corner, row, next } = found;
    const rowVec = map.dirVec(row);
    const nextVec = map.dirVec(next);
    const inside = corner.plus(rowVec).plus(nextVec);
    // 嵌在地板裡：L 裡面同一層是地板（實心），轉角上面是空的 → 箱子放在 L 上面
    const embedded = isSolid(bot.blockAt(inside)) && !isStorage(bot.blockAt(inside)) && isAir(bot.blockAt(corner.offset(0, 1, 0))); // L 裡面放了箱子不算地板
    const origin = embedded ? corner.offset(0, 1, 0) : inside;
    const double = s.CHEST === 'double';
    const chestText = double ? '大箱子' : '箱子';
    if (!columnFree(bot, origin, s.MAX_LAYERS)) {
        const what = columnFree(bot, origin, s.MAX_LAYERS) === null ? '區塊還沒載入，靠近一點再試' : `腳下要實心、上面 ${s.MAX_LAYERS} 格要空著或已經是箱子`;
        return { problem: `第一個${chestText}的位置 ${fmt(origin)} 放不了（${what}）` };
    }
    const width = measure(bot, origin, row, s.MAX_LAYERS);
    const depth = measure(bot, origin, next, s.MAX_LAYERS);
    let perRow = fitCount(width, s.SPACING, double ? 2 : 1);
    let rows = fitCount(depth, s.ROW_SPACING);
    if (perRow < 1) return { problem: `從 ${fmt(origin)} 往${ZH_DIR[row]}只有 ${width} 格空地，放不下一個大箱子（要 2 格）` }; // 小箱子 width ≥ 1 一定放得下
    if (rows < 1) return { problem: `從 ${fmt(origin)} 往${ZH_DIR[next]}只有 ${depth} 格空地，放不下箱子加走道（要 2 格）` };
    if (limit.perRow > 0) perRow = Math.min(perRow, limit.perRow);
    if (limit.rows > 0) rows = Math.min(rows, limit.rows);
    const layout = { ORIGIN: [origin.x, origin.y, origin.z], FACING: next, ROW_DIR: row, NEXT_ROW_DIR: next, PER_ROW: perRow, ROWS: rows };
    const info = `L 型轉角 ${fmt(corner)}（${embedded ? '嵌在地板裡' : '擺在地板上'}），長邊往${ZH_DIR[row]}＝一排的方向，短邊往${ZH_DIR[next]}＝換排的方向；`
        + `第一個${double ? '大箱子左半邊' : '箱子'} ${fmt(origin)}，箱子正面朝${ZH_DIR[next]}；`
        + `量到空地 往${ZH_DIR[row]} ${width} 格、往${ZH_DIR[next]} ${depth} 格 → 一排 ${perRow} 個、${rows} 排，共 ${perRow * rows} 種物品`;
    return { layout, info };
}

module.exports = { analyzeL, layoutFromCorner, measure, columnFree, fitCount, CORNER_CONFIG };
