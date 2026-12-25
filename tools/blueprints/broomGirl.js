// 大型立體人物：被掃把打頭的粉紅頭髮女孩（從 2D 圖轉成 3D）。
// 做法：每個部位是一個「這個點在不在裡面」的函式（橢圓球、膠囊、錐），排前面的優先；
// 最後只留外殼，裡面是空的。座標單位是格，正面朝南（+z），看著正面時 +x 在右手邊。
const { Canvas } = require('./canvas');

const C = {
    hair: 'pink_wool', hairDark: 'pink_concrete', skin: 'smooth_quartz', blush: 'cherry_planks',
    white: 'white_concrete', shade: 'light_gray_concrete', black: 'black_concrete', eye: 'snow_block',
    red: 'red_concrete', gold: 'gold_block', straw: 'smooth_sandstone', strawLight: 'end_stone', strawDark: 'oak_planks', wood: 'spruce_planks', tear: 'packed_ice'
};

const ellipsoid = (x, y, z, cx, cy, cz, rx, ry, rz) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2 <= 1;

/** 沿著一串點的管子；每個點是 [x, y, z, 半徑]，中間平滑變化。 */
function tube(x, y, z, points) {
    for (let i = 0; i + 1 < points.length; i++) {
        const [a, b] = [points[i], points[i + 1]];
        const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2)));
        if (Math.hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t) <= a[3] + (b[3] - a[3]) * t) return true;
    }
    return false;
}

/** 折線在 x 的高度。 */
function lineAt(points, x) {
    if (x <= points[0][0]) return points[0][1];
    for (let i = 0; i + 1 < points.length; i++) {
        const [[x1, y1], [x2, y2]] = [points[i], points[i + 1]];
        if (x <= x2) return y1 + (y2 - y1) * (x - x1) / (x2 - x1);
    }
    return points[points.length - 1][1];
}

function inPolygon(x, y, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [[xi, yi], [xj, yj]] = [points[i], points[j]];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// 瀏海下緣（照圖描的尖角）
const BANGS = [[-23, 50], [-19, 55], [-15, 61], [-13, 60], [-7, 72], [-2, 62], [1, 64], [4, 59], [11, 72], [15, 64], [19, 59], [23, 53]];

const AHOGE = [[-4, 91, 2, 3.6], [-7, 96, 2, 3.3], [-7.5, 101, 2, 3], [-5, 105, 2, 2.5], [-1, 107.5, 2, 1.8], [4, 107, 2, 0.9]];
const BRISTLES = [[-1, 88], [2, 103], [6, 105], [21, 104], [22, 80], [10, 80]];

/** 第二版的眼淚：從閉著的眼睛流下來，中間一格白、兩邊淡藍，底下圓圓的。不是眼淚回傳 null。 */
function tearColor(x, y) {
    const dx = Math.abs(Math.abs(x) - 13);
    if (y > 56 || y < 45 || dx > 1) return null;
    if (dx === 0) return y === 45 ? C.tear : C.eye;
    return y >= 46 ? C.tear : null;
}

/** 第二版的眼睛：閉著的一條線，左邊一撇往中間翹的八字眉。不是眼睛回傳 null。 */
function closedEye(x, y) {
    if (Math.abs(Math.abs(x) - 12) <= 5 && y >= 57 && y < 59) return C.black;
    return x >= -9 && x <= -4 && Math.abs(y - 65 - (x + 9) * 0.6) < 0.8 ? C.black : null;
}

function faceColor(x, y, crying) {
    if (crying) {
        const eye = closedEye(x, y);
        if (eye) return eye;
    } else for (const cx of [-11.5, 11.5]) {
        const dx = x - cx;
        if (Math.abs(dx) <= 5.5 && y >= 57 && y < 59) return C.black;                       // 半垂的眼皮
        const inner = (dx / 1.6) ** 2 + ((y - 53.5) / 4.6) ** 2;
        if (y < 57 && inner <= 1) return C.eye;                                              // 死魚眼
        if (y < 57 && (dx / 2.8) ** 2 + ((y - 53.5) / 5.9) ** 2 <= 1) return C.black;
    }
    // 貓嘴：上緣兩個小弧，下面張開
    const mx = Math.abs(x);
    const lip = [48, 49, 49, 48, 47][mx];
    if (y === lip) return C.black;
    if (mx <= 3 && y < lip && y >= 43 + mx) return y === 43 + mx || mx === 3 ? C.black : C.hairDark;
    if ((x / 9) ** 2 + ((y - 60) / 5.5) ** 2 <= 1) return C.blush;                           // 眉心的陰影
    return C.skin;
}

function flowerAt(x, y) {
    const [dx, dy] = [x - 18, y - 73];
    const r = Math.hypot(dx, dy);
    if (r <= 1.1) return C.gold;
    if (r <= 3.4 + 1.6 * Math.cos(5 * (Math.atan2(dy, dx) - Math.PI / 2))) return C.eye;
    return x > 8.5 && x < 15 && Math.abs(y - 70 - (x - 9) * 0.25) < 0.8 ? C.eye : null;      // 髮夾
}

/** 這一點是什麼方塊；空的回傳 null。crying：第二版（閉眼流淚）。 */
function sample(x, y, z, crying) {
    const side = Math.sign(x) || 1;
    const ax = Math.abs(x);

    // 掃把：先畫柄，刷毛被頭壓住的部分讓給頭髮
    const inHair = ellipsoid(x, y, z, 0, 67, -1, 28, 26, 26);
    if (!inHair) {
        if (tube(x, y, z, [[20, 101, 0, 2.2], [30, 101.5, 0, 2.6], [50, 100.5, 0, 3.4]])) return C.wood;
        if (Math.abs(z) <= 7 - Math.max(0, y - 98) * 0.35 && inPolygon(x, y, BRISTLES)) {
            if (x > 19.5) return C.strawDark;
            return y < 91 - x * 0.35 ? C.strawLight : C.straw;
        }
    }
    if (tube(x, y, z, AHOGE)) return x > -6 && y > 103 ? C.hairDark : C.hair;

    // 頭髮
    const bangs = lineAt(BANGS, x);
    const opening = z > 5 && ax < 23.5 && y < bangs;
    if (y > 42 && ellipsoid(x, y, z, 0, 67, 0, 29, 27, 27) && z > 0) {
        const flower = flowerAt(x, y);
        if (flower) return flower;                                                          // 花髮夾比頭髮凸一格
    }
    if (inHair && y > 43 && !opening) {
        if (z > 5 && ax < 23 && y < bangs + 1.6) return C.hairDark;                          // 瀏海邊緣描深
        const strand = [-21, -7, 11].some((s) => Math.abs(x - s - (y - 72) * 0.12 * Math.sign(s)) < 0.6);
        if (z > 5 && strand && y > bangs && y < 82) return C.hairDark;                       // 髮絲
        if (z < -8 && Math.abs(x % 9) < 0.6 && y < 70) return C.hairDark;
        return C.hair;
    }
    // 兩側翹起來的髮尾
    if (tube(ax, y, z, [[24, 62, 2, 5], [28, 57, 3, 3.4], [33, 57.5, 4, 0.8]])) return C.hair;
    if (crying && z > 3 && ellipsoid(x, y, z, 0, 60, 1, 24.7, 19.7, 22.7)) {
        const tear = tearColor(x, y);
        if (tear) return tear;                                                               // 眼淚比臉凸一格
    }
    if (ellipsoid(x, y, z, 0, 60, 1, 23.5, 18.5, 21.5)) return z > 3 ? faceColor(x, y, crying) : C.skin;

    // 雙馬尾和黑色蝴蝶結
    if (ellipsoid(ax, y, z, 23, 41, 7, 1.9, 1.9, 1.9)) return C.gold;
    const bow = Math.abs(ax - 23);
    if (bow < 8.5 && Math.abs(y - 41 - (ax - 23) * 0.12) < 1.6 + bow * 0.3 && Math.abs(z - 3) < 3.2) return C.black;
    if (tube(ax, y, z, [[20, 46, 0, 4.5], [23, 40, 0, 4], [27, 30, 0, 6.5], [28, 20, 0, 6], [26, 11, 1, 3.8], [23, 5, 2, 0.8]])) {
        return Math.abs(ax - 26 - Math.sin(y / 5)) < 0.7 ? C.hairDark : C.hair;
    }

    // 領子、紅色領結、金鈴鐺
    if (ellipsoid(x, y, z, 0, 31.5, 11, 2.3, 2.3, 2.3)) return C.gold;
    if (ax < 7.5 && Math.abs(y - 36) < 1.2 + ax * 0.36 && Math.abs(z - 9) < 2.6) return ax < 1.6 ? C.hairDark : C.red;
    if (y > 35 && y < 42 && ellipsoid(x, 0, z, 0, 0, 0, 11.5 - (y - 35) * 0.5, 1, 9.5 - (y - 35) * 0.3) && ax > (39 - y) * 0.9) return y < 36.2 ? C.shade : C.white;
    if (y > 35 && y < 46 && Math.hypot(x, z) < 7) return C.skin;

    // 手：黑色短袖、白色荷葉邊、皮膚
    if (tube(ax, y, z, [[9, 35, 0, 4.3], [13, 31, 0, 4.6]])) return C.black;
    if (tube(ax, y, z, [[13.5, 30, 0, 4.9], [14.5, 28.5, 0, 5]])) return C.white;
    if (tube(ax, y, z, [[14, 30, 0, 3], [18, 19, 3, 3.1]])) return C.skin;

    // 身體和裙子：黑色洋裝，前面白圍裙
    const apron = z > 2 && ax < 9 + Math.max(0, 25 - y) * 0.45;
    const pleat = [3, 7, 11].includes(ax);
    if (y >= 23 && y < 38 && ellipsoid(x, 0, z, 0, 0, 0, 10.5 - (y - 23) * 0.06, 1, 8.5)) {
        if (y < 25) return C.white;                                                          // 腰帶
        return apron && ax < 8 ? (pleat && y < 30 ? C.shade : C.white) : C.black;
    }
    if (y >= 11 && y < 23) {
        const r = 10.5 + (23 - y) * 0.75 + Math.sin(Math.atan2(z, x) * 12) * 0.6;
        if (Math.hypot(x, z * 1.12) < r) {
            if (y < 13) return C.white;                                                      // 裙襬白邊
            return apron ? (pleat && y < 20 ? C.shade : C.white) : C.black;
        }
    }
    if (z < 0 && ax < 9 && tube(ax, y, z, [[0, 25, -9.5, 2], [7, 28, -10.5, 3], [7, 22, -10.5, 2.5], [0, 25, -9.5, 1.5]])) return C.white; // 背後的圍裙結
    // 腿、白襪、黑鞋
    const lx = ax - 6;
    if (y < 4 && ellipsoid(lx, y, z, 0, 0.5, 1.5, 5, 3.8, 7)) return C.black;
    if (y < 12 && Math.hypot(lx, z) < 3.9) return y < 9 ? (y > 7.5 ? C.hairDark : C.white) : C.skin;
    return null;
}

function broomGirl({ crying = false } = {}) {
    const solid = new Map();
    const at = (x, y, z) => solid.get(`${x},${y},${z}`);
    for (let y = 0; y <= 110; y++) for (let z = -30; z <= 30; z++) for (let x = -38; x <= 53; x++) {
        const name = sample(x, y, z, crying);
        if (name) solid.set(`${x},${y},${z}`, name);
    }
    const c = new Canvas();
    for (const [key, name] of solid) {
        const [x, y, z] = key.split(',').map(Number);
        const hidden = at(x + 1, y, z) && at(x - 1, y, z) && at(x, y + 1, z) && at(x, y - 1, z) && at(x, y, z + 1) && at(x, y, z - 1);
        if (!hidden) c.set(x, y, z, name);
    }
    return c;
}

module.exports = { broomGirl };
