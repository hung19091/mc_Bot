// 建築用的飛行路線：在「身體塞得下的空格」之間找路（A*，只走上下左右前後六個方向，路線經過每格正中央）。
//
// 以前的航道只有「原地直直往上 → 水平飛 → 垂直降落」一種，BOT 頭頂有方塊（屋簷、上層的紅石）就整個飛不出去。
// 現在一格一格找：在建築裡面移動成本比較高（insideCost 倍），所以稍微遠一點就會先往上飛到藍圖最高點上方
// aboveTop 格，從上面繞過去再降下來；被困在屋簷下會先橫移出來再往上；目標在屋簷下會從旁邊的開口鑽進去。
const { Vec3 } = require('vec3');
const { isSpaceClear } = require('../task/flight');

const ROUTE_CONFIG = {
    aboveTop: 2,          // 巡航高度：腳比藍圖最高的方塊高這麼多格
    insideCost: 3,        // 在巡航高度以下（建築裡）每走一格的成本；上面是 1
    margin: 6,            // 搜尋範圍：起點、終點外圍多留幾格
    maxExpansions: 60000  // 最多展開幾格（找不到就放棄，避免卡住連線）
};

const DIRECTIONS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const cellKey = (x, y, z) => `${x},${y},${z}`;

/** 最小堆積（A* 的待展開清單）。 */
class MinHeap {
    constructor() { this.items = []; }
    get size() { return this.items.length; }
    push(item) {
        const a = this.items;
        a.push(item);
        let i = a.length - 1;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (a[parent].f <= a[i].f) break;
            [a[parent], a[i]] = [a[i], a[parent]];
            i = parent;
        }
    }
    pop() {
        const a = this.items;
        const top = a[0];
        const last = a.pop();
        if (a.length > 0) {
            a[0] = last;
            let i = 0;
            for (; ;) {
                const l = i * 2 + 1;
                const r = l + 1;
                let m = i;
                if (l < a.length && a[l].f < a[m].f) m = l;
                if (r < a.length && a[r].f < a[m].f) m = r;
                if (m === i) break;
                [a[m], a[i]] = [a[i], a[m]];
                i = m;
            }
        }
        return top;
    }
    peek() { return this.items[0]; }
}

/** 去掉同一條直線上的中間點，只留轉彎處（飛行時每個點都會減速停下）。 */
function simplify(points) {
    if (points.length <= 2) return points;
    const result = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        const a = points[i].minus(result[result.length - 1]);
        const b = points[i + 1].minus(points[i]);
        const sameDirection = Math.sign(a.x) === Math.sign(b.x) && Math.sign(a.y) === Math.sign(b.y) && Math.sign(a.z) === Math.sign(b.z);
        if (!sameDirection) result.push(points[i]);
    }
    result.push(points[points.length - 1]);
    return result;
}

/**
 * 從 from 找一條飛到任一個目標格的路線。
 * @param {import('mineflayer').Bot} bot
 * @param {Vec3} from 腳的位置
 * @param {{feet: Vec3, penalty?: number}[]} goals 可以停的位置（腳的位置，格子正中央）；penalty 是額外成本（越小越想停那裡）
 * @param {{topY?: number}} [options] topY：藍圖最高的方塊 y；沒給就不分裡外
 * @returns {{points: Vec3[], goal: {feet: Vec3}, cost: number}|null}
 */
function planAirRoute(bot, from, goals, { topY = -Infinity } = {}) {
    if (goals.length === 0) return null;
    const cruiseY = topY + ROUTE_CONFIG.aboveTop;
    const start = from.floored();
    const goalByKey = new Map(goals.map((g) => [cellKey(Math.floor(g.feet.x), Math.floor(g.feet.y), Math.floor(g.feet.z)), g]));

    // 搜尋範圍：起點、所有目標、巡航高度都包進去
    const xs = [start.x, ...goals.map((g) => Math.floor(g.feet.x))];
    const ys = [start.y, ...goals.map((g) => Math.floor(g.feet.y))];
    const zs = [start.z, ...goals.map((g) => Math.floor(g.feet.z))];
    const m = ROUTE_CONFIG.margin;
    const bounds = {
        minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m,
        minY: Math.min(...ys) - 2, maxY: Math.max(...ys, Number.isFinite(cruiseY) ? cruiseY : -Infinity) + 2,
        minZ: Math.min(...zs) - m, maxZ: Math.max(...zs) + m
    };
    const inBounds = (x, y, z) => x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY && z >= bounds.minZ && z <= bounds.maxZ;

    const passCache = new Map();
    const passable = (x, y, z, key) => {
        if (!passCache.has(key)) passCache.set(key, isSpaceClear(bot, new Vec3(x + 0.5, y, z + 0.5)));
        return passCache.get(key);
    };
    const stepCost = (y) => (y >= cruiseY ? 1 : ROUTE_CONFIG.insideCost);
    const heuristic = (x, y, z) => {
        let best = Infinity;
        for (const g of goals) {
            const d = Math.abs(Math.floor(g.feet.x) - x) + Math.abs(Math.floor(g.feet.y) - y) + Math.abs(Math.floor(g.feet.z) - z);
            if (d < best) best = d;
        }
        return best;
    };

    const startKey = cellKey(start.x, start.y, start.z);
    const open = new MinHeap();
    const gScore = new Map([[startKey, 0]]);
    const cameFrom = new Map();
    open.push({ x: start.x, y: start.y, z: start.z, key: startKey, g: 0, f: heuristic(start.x, start.y, start.z) });
    let best = null; // { key, cost, goal }
    let expansions = 0;

    while (open.size > 0) {
        if (best && open.peek().f >= best.cost) break;
        const node = open.pop();
        if (node.g > gScore.get(node.key)) continue; // 舊的紀錄
        const goal = goalByKey.get(node.key);
        if (goal) {
            const cost = node.g + (goal.penalty || 0);
            if (!best || cost < best.cost) best = { key: node.key, cost, goal };
        }
        if (++expansions > ROUTE_CONFIG.maxExpansions) break;
        for (const [dx, dy, dz] of DIRECTIONS) {
            const x = node.x + dx;
            const y = node.y + dy;
            const z = node.z + dz;
            if (!inBounds(x, y, z)) continue;
            const key = cellKey(x, y, z);
            if (!passable(x, y, z, key)) continue;
            const g = node.g + stepCost(Math.max(y, node.y));
            if (g >= (gScore.has(key) ? gScore.get(key) : Infinity)) continue;
            gScore.set(key, g);
            cameFrom.set(key, node.key);
            open.push({ x, y, z, key, g, f: g + heuristic(x, y, z) });
        }
    }
    if (!best) return null;

    const cells = [];
    for (let key = best.key; key !== undefined; key = cameFrom.get(key)) cells.push(key);
    cells.reverse();
    const points = cells.map((key) => {
        const [x, y, z] = key.split(',').map(Number);
        return new Vec3(x + 0.5, y, z + 0.5);
    });
    return { points: simplify(points), goal: best.goal, cost: best.cost };
}

module.exports = { planAirRoute, simplify, ROUTE_CONFIG };
