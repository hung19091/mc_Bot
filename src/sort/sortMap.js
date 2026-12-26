// 分類倉儲的格子座標與倉儲清單（storage-map.json）。
//
// 格子：config.js 的 SORT.ORIGIN 是第 0 格箱子（最下層）的座標；大箱子模式（SORT.CHEST 'double'）是左半邊，右半邊在它往 ROW_DIR 一格。
// 同一排往 ROW_DIR 每隔 SPACING 格一個，一排 PER_ROW 個，排滿往 NEXT_ROW_DIR 隔 ROW_SPACING 格開下一排。
// 箱子正面朝 FACING，BOT 站在箱子（大箱子左半邊）正面那一格操作，告示牌也貼在那裡。一格滿了往上疊，最多 MAX_LAYERS 層。
//
// 倉儲清單是 BOT 自己寫的 JSON（不進 git），記每種物品在第幾格、疊了幾層、有沒有裝到一半的界伏盒：
// {
//   "items": { "cobblestone": { "slot": 0, "pos": [x, y, z], "layers": 1, "partial": true, "double": true, "zh": "鵝卵石" } },
//   "blocked": [3],  // 這幾格原本就有東西擋著，不用
//   "layout": { "ORIGIN": [x, y, z], "FACING": "south", "ROW_DIR": "east", ... }  // 私訊 sortsetup 從 L 型算的（config 沒填 ORIGIN 才用）
// }
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');

const ROOT = path.resolve(__dirname, '../..');

const DIRECTIONS = {
    east: new Vec3(1, 0, 0),
    west: new Vec3(-1, 0, 0),
    south: new Vec3(0, 0, 1),
    north: new Vec3(0, 0, -1)
};
const DIRECTION_NAMES = { 東: 'east', 西: 'west', 南: 'south', 北: 'north' };

/** 'east'、'東' → 方向向量；寫錯回傳 null。 */
function dirVec(name) {
    const key = DIRECTION_NAMES[name] || String(name || '').toLowerCase();
    return DIRECTIONS[key] || null;
}

/** 設定有沒有填好；有問題回傳說明，沒問題回傳 null。 */
function layoutProblem(s) {
    if (!Array.isArray(s.ORIGIN) || s.ORIGIN.length !== 3 || s.ORIGIN.some((n) => !Number.isFinite(n))) return 'config.js 的 SORT.ORIGIN 要寫第一個箱子的座標 [x, y, z]';
    for (const key of ['FACING', 'ROW_DIR', 'NEXT_ROW_DIR']) {
        if (!dirVec(s[key])) return `config.js 的 SORT.${key} 要寫 east／west／south／north（或 東西南北）：${s[key]}`;
    }
    const row = dirVec(s.ROW_DIR);
    const next = dirVec(s.NEXT_ROW_DIR);
    if (row.x * next.x + row.z * next.z !== 0) return 'SORT.ROW_DIR 和 SORT.NEXT_ROW_DIR 要互相垂直（例如 east 配 south）';
    const facing = dirVec(s.FACING);
    if (row.x * facing.x + row.z * facing.z !== 0) return 'SORT.FACING（箱子正面）要跟 SORT.ROW_DIR（一排的方向）垂直，不然 BOT 會站到隔壁箱子的位置';
    for (const key of ['SPACING', 'ROW_SPACING', 'PER_ROW', 'ROWS', 'MAX_LAYERS']) {
        if (!Number.isInteger(s[key]) || s[key] <= 0) return `config.js 的 SORT.${key} 要是正整數：${s[key]}`;
    }
    if (s.ROW_SPACING < 2) return 'SORT.ROW_SPACING 至少要 2，不然下一排的 BOT 會站到這一排箱子的位置';
    if (s.CHEST !== undefined && !['single', 'double'].includes(s.CHEST)) return `config.js 的 SORT.CHEST 要寫 'single'（小箱子）或 'double'（大箱子）：${s.CHEST}`;
    if (s.SPACING < 2) {
        return s.CHEST === 'double'
            ? 'SORT.SPACING 至少要 2：每格是大箱子，佔 2 格寬（建議 3，中間空 1 格）'
            : 'SORT.SPACING 至少要 2：小箱子左右要空 1 格，不然會跟旁邊的合成大箱子';
    }
    return null;
}

const totalSlots = (s) => s.PER_ROW * s.ROWS;

/** 第 index 格最下層箱子（大箱子是左半邊）的座標。 */
function slotBase(s, index) {
    const col = index % s.PER_ROW;
    const row = Math.floor(index / s.PER_ROW);
    return new Vec3(...s.ORIGIN)
        .plus(dirVec(s.ROW_DIR).scaled(col * s.SPACING))
        .plus(dirVec(s.NEXT_ROW_DIR).scaled(row * s.ROW_SPACING));
}

/** BOT 操作箱子時站的那一格（箱子正面前面）。 */
const frontOf = (s, base) => base.plus(dirVec(s.FACING));

const mapPath = (s) => path.resolve(ROOT, s.MAP_FILE || 'storage-map.json');
const emptyMap = () => ({ items: {}, blocked: [] });

/**
 * 讀倉儲清單。檔案不存在回傳空的；寫壞了丟出錯誤（不要蓋掉主人的資料）。
 * @returns {{items: Object<string, {slot: number, pos: number[], layers: number, partial: boolean, zh?: string}>, blocked: number[]}}
 */
function loadMap(file) {
    if (!fs.existsSync(file)) return emptyMap();
    const text = fs.readFileSync(file, 'utf8');
    let data;
    try {
        data = JSON.parse(text);
    } catch (err) {
        throw new Error(`${path.basename(file)} 格式錯了（${err.message}），請修好或刪掉再試`);
    }
    const result = { items: data.items || {}, blocked: Array.isArray(data.blocked) ? data.blocked : [] };
    if (data.layout && typeof data.layout === 'object') result.layout = data.layout; // sortsetup 從 L 型算出來的格子設定
    if (Array.isArray(data.placedShulkers) && data.placedShulkers.length > 0) result.placedShulkers = data.placedShulkers; // 放在地上還沒敲回來的界伏盒
    if (Array.isArray(data.noStack) && data.noStack.length > 0) result.noStack = data.noStack; // 試過廢土堆疊沒反應的物品（下次不試）
    return result;
}

/** 寫倉儲清單：先寫暫存檔再改名，寫到一半斷電也不會壞掉。 */
function saveMap(file, map) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
}

/** 下一個沒用過、沒被擋住的格子；全用完回傳 -1。 */
function nextFreeSlot(map, s) {
    const used = new Set([...Object.values(map.items).map((entry) => entry.slot), ...map.blocked]);
    for (let i = 0; i < totalSlots(s); i++) {
        if (!used.has(i)) return i;
    }
    return -1;
}

module.exports = { dirVec, layoutProblem, totalSlots, slotBase, frontOf, mapPath, loadMap, saveMap, nextFreeSlot, emptyMap };
