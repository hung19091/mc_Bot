// 四座建築的設計。改大小、換材料改這裡，再跑 node tools/blueprints/generate.js 輸出資料夾
const { Canvas, OPPOSITE } = require('./canvas');
const { broomGirl } = require('./broomGirl');

/** 固定的亂數（同一格每次結果一樣），用來混搭破損的磚。 */
function noise(x, y, z) {
    let h = (x * 374761393 + y * 668265263 + z * 2147483647 + 1274126177) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 日式屋頂的屋簷：外圈兩排半磚（平緩）、角落翹起，再往內一圈一圈用樓梯升高。
 * (x1,z1)-(x2,z2) 是屋簷最外圈；rings 是樓梯圈數。回傳下一圈的範圍與高度。
 */
function roof(c, x1, z1, x2, z2, y, mat, rings) {
    c.ring(x1, z1, x2, z2, (x, z, side, corner) => c.slab(x, y, z, `${mat.shape}_slab`, corner ? 'top' : 'bottom'));
    for (const x of [x1, x2]) for (const z of [z1, z2]) c.slab(x, y + 1, z, `${mat.shape}_slab`);
    c.ring(x1 + 1, z1 + 1, x2 - 1, z2 - 1, (x, z, side, corner) => (corner ? c.set(x, y, z, mat.full) : c.slab(x, y, z, `${mat.shape}_slab`, 'top')));
    for (let i = 0; i < rings; i++) {
        const k = i + 2;
        c.ring(x1 + k, z1 + k, x2 - k, z2 - k, (x, z, side) => c.stairs(x, y + 1 + i, z, `${mat.shape}_stairs`, OPPOSITE[side]));
    }
    const k = rings + 2;
    return { x1: x1 + k, z1: z1 + k, x2: x2 - k, z2: z2 - k, y: y + 1 + rings };
}

/** 屋脊：一條實心橫樑，兩端翹起。 */
function ridge(c, r, name, slabName) {
    c.fill(r.x1 - 1, r.y, r.z1, r.x2 + 1, r.y, r.z2, name);
    for (const x of [r.x1 - 1, r.x2 + 1]) c.slab(x, r.y + 1, r.z1, slabName);
}

/** 櫻花樹：(x,z) 樹幹、y 是樹幹最底下。 */
function cherryTree(c, x, y, z, height) {
    c.fill(x, y, z, x, y + height - 1, z, 'cherry_log', { axis: 'y' });
    const top = y + height;
    for (let dy = -2; dy <= 2; dy++) {
        const radius = [2.3, 3.3, 3.4, 2.6, 1.5][dy + 2];
        for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
            const d = Math.hypot(dx, dz) + noise(x + dx, dy, z + dz) * 0.7;
            if (d <= radius && !c.get(x + dx, top + dy, z + dz)) c.set(x + dx, top + dy, z + dz, 'cherry_leaves', { distance: '1', persistent: 'true', waterlogged: 'false' });
        }
    }
}

/** 石燈籠。 */
function stoneLantern(c, x, y, z) {
    c.set(x, y, z, 'stone_bricks');
    c.set(x, y + 1, z, 'stone_bricks');
    c.lantern(x, y + 2, z, false);
}

function teaHouse() {
    const c = new Canvas();
    const W = 20; // 庭院 21×21
    const D = 20;
    c.fill(0, 0, 0, W, 0, D, 'grass_block', { snowy: 'false' });
    // 房子平台（緣側）x 4~16、z 2~12，室內 x 6~14、z 4~10
    c.fill(4, 1, 2, 16, 1, 12, 'spruce_planks');
    c.ring(4, 2, 16, 12, (x, z, side) => c.set(x, 1, z, 'stripped_spruce_log', { axis: side === 'north' || side === 'south' ? 'x' : 'z' }));
    c.fill(7, 1, 5, 13, 1, 9, 'bamboo_planks');
    const posts = new Set(['6,4', '9,4', '11,4', '14,4', '6,7', '14,7', '6,10', '9,10', '11,10', '14,10']);
    c.ring(6, 4, 14, 10, (x, z, side) => {
        for (let y = 2; y <= 4; y++) {
            if (posts.has(`${x},${z}`)) c.set(x, y, z, 'stripped_spruce_log', { axis: 'y' });
            else if (y === 2) c.set(x, y, z, 'white_concrete');
            else c.set(x, y, z, 'white_stained_glass_pane');
        }
        c.set(x, 5, z, 'stripped_spruce_log', { axis: side === 'north' || side === 'south' ? 'x' : 'z' });
        c.set(x, 6, z, 'white_concrete');
    });
    // 正面的門
    c.door(10, 2, 10, 'spruce_door', 'north', 'left');
    c.set(10, 4, 10, 'spruce_planks');
    // 緣側柱子
    for (const x of [4, 8, 12, 16]) for (const z of [2, 12]) c.fill(x, 2, z, x, 4, z, 'spruce_fence');
    for (const x of [4, 16]) c.fill(x, 2, 7, x, 4, 7, 'spruce_fence');
    const mat = { shape: 'dark_oak', full: 'dark_oak_planks' };
    const top = roof(c, 3, 1, 17, 13, 5, mat, 4);
    ridge(c, top, 'stripped_spruce_log', 'dark_oak_slab');
    for (const b of [...c.blocks.values()].filter((b) => b.y === 10 && b.name === 'stripped_spruce_log')) b.props.axis = 'x';
    for (const x of [8, 12]) for (const z of [2, 12]) c.set(x, 5, z, 'dark_oak_planks');
    for (const x of [4, 16]) c.set(x, 5, 7, 'dark_oak_planks');
    for (const x of [6, 14]) { c.set(x, 5, 12, 'dark_oak_planks'); c.lantern(x, 4, 12, true); }
    // 室內：橫樑吊燈、矮桌、坐墊、木桶
    c.fill(7, 5, 7, 13, 5, 7, 'stripped_spruce_log', { axis: 'x' });
    for (const x of [8, 12]) c.lantern(x, 4, 7, true);
    for (const x of [9, 10, 11]) c.slab(x, 2, 7, 'dark_oak_slab', 'top');
    for (const [x, z] of [[9, 6], [11, 6], [9, 8], [11, 8]]) c.set(x, 2, z, 'red_carpet');
    for (const x of [7, 13]) c.set(x, 2, 5, 'barrel', { facing: 'up', open: 'false' });
    // 庭院：台階、踏石小路、枯山水、石燈籠、櫻花樹、圍籬
    c.fill(9, 1, 13, 11, 1, 13, 'stone_brick_slab', { type: 'bottom', waterlogged: 'false' });
    for (let z = 14; z <= D; z++) for (let x = 9; x <= 11; x++) c.set(x, 0, z, noise(x, 0, z) < 0.6 ? 'stone_bricks' : 'andesite');
    c.fill(2, 0, 14, 7, 0, 18, (x, y, z) => (Math.hypot((x - 4.5) / 3, (z - 16) / 2.5) <= 1.05 ? 'smooth_quartz' : null));
    for (const [x, z] of [[4, 16], [5, 16], [3, 15]]) c.set(x, 1, z, 'mossy_cobblestone');
    c.set(4, 2, 16, 'mossy_cobblestone');
    stoneLantern(c, 8, 1, 16);
    stoneLantern(c, 12, 1, 16);
    cherryTree(c, 16, 1, 16, 5);
    c.ring(0, 0, W, D, (x, z, side, corner) => {
        if (side === 'south' && x >= 9 && x <= 11) return;
        if (corner || (side === 'south' && (x === 8 || x === 12))) {
            c.set(x, 1, z, 'stripped_spruce_log', { axis: 'y' });
            c.lantern(x, 2, z, false);
        } else c.set(x, 1, z, 'spruce_fence');
    });
    return c;
}

function shrine() {
    const c = new Canvas();
    const C = 9; // 中線，整塊地 19×33
    c.fill(0, 0, 0, 18, 0, 32, 'grass_block', { snowy: 'false' });
    c.fill(C - 2, 0, 12, C + 2, 0, 32, (x, y, z) => (Math.abs(x - C) === 2 ? 'polished_andesite' : noise(x, 1, z) < 0.65 ? 'stone_bricks' : 'andesite'));
    // 鳥居
    for (const x of [C - 4, C + 4]) {
        c.fill(x, 1, 28, x, 1, 28, 'black_concrete');
        c.fill(x, 2, 28, x, 7, 28, 'red_concrete');
    }
    c.fill(C - 5, 6, 28, C + 5, 6, 28, 'red_concrete');
    c.set(C, 7, 28, 'gold_block');
    c.fill(C - 5, 8, 28, C + 5, 8, 28, 'red_concrete');
    c.fill(C - 5, 9, 28, C + 5, 9, 28, 'black_concrete');
    for (const [x, facing] of [[C - 6, 'west'], [C + 6, 'east']]) {
        c.stairs(x, 8, 28, 'polished_blackstone_stairs', OPPOSITE[facing], 'top');
        c.set(x, 9, 28, 'black_concrete');
        c.slab(x, 10, 28, 'polished_blackstone_slab');
    }
    // 參道石燈籠
    for (const z of [15, 19, 23]) for (const x of [C - 4, C + 4]) stoneLantern(c, x, 1, z);
    // 石台（兩階）與樓梯
    c.fill(2, 1, 1, 16, 1, 12, 'stone_bricks');
    c.fill(3, 2, 2, 15, 2, 11, 'stone_bricks');
    c.fill(4, 2, 3, 14, 2, 10, 'spruce_planks');
    for (let x = C - 2; x <= C + 2; x++) {
        c.stairs(x, 1, 13, 'stone_brick_stairs', 'north');
        c.stairs(x, 2, 12, 'stone_brick_stairs', 'north');
    }
    // 本殿：x 5~13、z 4~10，紅柱白牆
    const posts = new Set(['5,4', '8,4', '10,4', '13,4', '5,7', '13,7', '5,10', '7,10', '11,10', '13,10']);
    c.ring(5, 4, 13, 10, (x, z, side) => {
        for (let y = 3; y <= 6; y++) {
            if (posts.has(`${x},${z}`)) c.set(x, y, z, 'red_concrete');
            else if (z === 10 && x >= 8 && x <= 10) { if (y === 6) c.set(x, y, z, 'red_concrete'); } // 正面敞開
            else if (y === 4 || y === 5) c.set(x, y, z, side === 'north' ? 'white_concrete' : 'spruce_fence');
            else c.set(x, y, z, 'white_concrete');
        }
        c.set(x, 7, z, 'red_concrete');
        c.set(x, 8, z, 'white_concrete');
    });
    const top = roof(c, 2, 1, 16, 13, 7, { shape: 'dark_oak', full: 'dark_oak_planks' }, 4);
    ridge(c, top, 'red_concrete', 'dark_oak_slab');
    c.set(C, 12, 7, 'gold_block');
    // 屋簷下的柱子與燈籠
    for (const x of [4, 14]) for (const z of [3, 11]) c.fill(x, 3, z, x, 6, z, 'dark_oak_fence');
    for (const [x, z] of [[4, 3], [14, 3], [4, 11], [14, 11]]) c.set(x, 7, z, 'dark_oak_planks');
    for (const x of [7, 11]) { c.set(x, 7, 11, 'dark_oak_planks'); c.lantern(x, 6, 11, true); }
    // 殿內：供桌、金色神鏡、燈
    c.fill(8, 3, 5, 10, 3, 5, 'red_concrete');
    c.set(9, 4, 5, 'gold_block');
    c.lantern(8, 4, 5, false);
    c.lantern(10, 4, 5, false);
    c.fill(8, 3, 7, 10, 3, 9, 'red_carpet');
    cherryTree(c, 3, 1, 19, 5);
    cherryTree(c, 15, 1, 21, 6);
    return c;
}

function pagoda() {
    const c = new Canvas();
    const C = 8; // 中心，17×17
    const sq = (h) => [C - h, C - h, C + h, C + h];
    c.fill(0, 0, 0, 16, 0, 16, (x, y, z) => (noise(x, y, z) < 0.75 ? 'stone_bricks' : 'andesite'));
    c.fill(2, 1, 2, 14, 1, 14, 'polished_andesite');
    for (let x = C - 1; x <= C + 1; x++) c.stairs(x, 1, 15, 'stone_brick_stairs', 'north');
    for (const x of [1, 15]) for (const z of [1, 15]) stoneLantern(c, x, 1, z);
    const mat = { shape: 'deepslate_tile', full: 'deepslate_tiles' };
    let y = 2;
    let top;
    [4, 3, 2].forEach((h, tier) => {
        c.ring(...sq(h), (x, z, side, corner) => {
            const off = Math.abs(side === 'north' || side === 'south' ? x - C : z - C);
            const post = corner || (h > 2 && off === 2);
            const doorway = tier === 0 && side === 'south' && off === 0;
            for (let dy = 0; dy < 4; dy++) {
                if (post || dy === 3) c.set(x, y + dy, z, 'red_concrete');
                else if (doorway && dy < 2) continue;
                else if (dy === 0 || off > 1) c.set(x, y + dy, z, 'white_concrete');
                else c.set(x, y + dy, z, 'spruce_fence');
            }
            c.set(x, y + 4, z, 'white_concrete');
            c.set(x, y + 5, z, 'white_concrete');
        });
        if (tier === 0) c.door(C, y, C + h, 'spruce_door', 'north', 'left');
        const eave = y + 4;
        const last = tier === 2;
        top = roof(c, ...sq(h + 3), eave, mat, last ? 4 : 2);
        // 屋簷四角的燈籠（掛在實心角塊下面）
        for (const x of [C - h - 2, C + h + 2]) for (const z of [C - h - 2, C + h + 2]) c.lantern(x, eave - 1, z, true);
        if (!last) {
            c.fill(C - h + 1, eave + 2, C - h + 1, C + h - 1, eave + 2, C + h - 1, 'spruce_planks'); // 上一層的地板
            y = eave + 3;
        }
    });
    // 塔頂相輪
    c.set(C, top.y, C, 'deepslate_tiles');
    c.set(C, top.y + 1, C, 'gold_block');
    c.fill(C, top.y + 2, C, C, top.y + 4, C, 'dark_oak_fence');
    c.set(C, top.y + 5, C, 'gold_block');
    // 中央心柱和梯子：一路爬到第三層
    c.fill(C, 2, C, C, top.y - 1, C, 'stripped_spruce_log', { axis: 'y' });
    for (let ly = 2; ly <= y; ly++) c.set(C, ly, C + 1, 'ladder', { facing: 'south', waterlogged: 'false' });
    // 每層室內的燈：掛在上一層地板下面（第三層放地上）
    for (const [dx, dz] of [[-2, -2], [2, -2]]) { c.lantern(C + dx, 7, C + dz, true); }
    c.lantern(C - 1, 14, C - 1, true);
    c.lantern(C - 1, y, C - 1, false);
    return c;
}

/** 地底水晶廢墟：全部是完整方塊，BOT 可以整座蓋完。 */
function ruins() {
    const c = new Canvas();
    const R = 16;
    const brick = (x, y, z) => {
        const n = noise(x, y, z);
        if (n < 0.42) return 'deepslate_bricks';
        if (n < 0.62) return 'cracked_deepslate_bricks';
        if (n < 0.8) return 'deepslate_tiles';
        if (n < 0.9) return 'cobbled_deepslate';
        return 'moss_block';
    };
    const disc = (y, r, name) => c.fill(-R, y, -R, R, y, R, (x, yy, z) => (Math.hypot(x, z) <= r ? (typeof name === 'function' ? name(x, yy, z) : name) : null));
    // 地板：同心圓花紋，邊緣長滿青苔
    disc(0, R + 0.4, (x, y, z) => {
        const d = Math.hypot(x, z);
        if (d > 12.5 && noise(x >> 1, 7, z >> 1) < 0.4) return 'moss_block';
        if (Math.abs(d - 8) < 0.5 || Math.abs(d - 13) < 0.5) return 'polished_deepslate';
        return brick(x, y, z);
    });
    // 能量水道：從祭壇往四方的發光線
    for (let r = 6; r <= 13; r++) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        c.set(dx * r, 0, dz * r, r % 3 === 0 ? 'sea_lantern' : 'cyan_stained_glass');
        for (const s of [-1, 1]) c.set(dx * r + dz * s, 0, dz * r + dx * s, 'polished_blackstone');
    }
    // 三階祭壇
    disc(1, 5.4, (x, y, z) => (Math.hypot(x, z) > 4.5 ? 'polished_deepslate' : brick(x, y, z)));
    disc(2, 3.7, (x, y, z) => (Math.hypot(x, z) > 2.9 ? 'chiseled_deepslate' : 'deepslate_tiles'));
    disc(3, 1.5, 'polished_blackstone');
    c.set(0, 3, 0, 'crying_obsidian');
    // 漂浮的巨大水晶：外殼玻璃，中心發光
    for (let y = 6; y <= 14; y++) {
        const r = y <= 9 ? (y - 6) * 0.8 : (14 - y) * 0.48;
        for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
            const d = Math.abs(x) + Math.abs(z);
            if (d > r + 0.35) continue;
            c.set(x, y, z, d === 0 && y > 6 && y < 14 ? 'sea_lantern' : noise(x, y, z) < 0.3 ? 'amethyst_block' : noise(z, y, x) < 0.5 ? 'cyan_stained_glass' : 'light_blue_stained_glass');
        }
    }
    // 祭壇四角的紫水晶柱
    for (const x of [-4, 4]) for (const z of [-4, 4]) {
        c.fill(x, 1, z, x, 3, z, 'polished_blackstone');
        c.set(x, 4, z, 'amethyst_block');
        c.set(x, 5, z, 'purple_stained_glass');
    }
    // 八根 2×2 巨柱，高度不一；0、1 和 4、5 之間的橫樑還在
    const heights = [10, 10, 5, 8, 10, 10, 7, 3];
    const spots = heights.map((h, i) => {
        const a = (i + 0.5) * Math.PI / 4;
        return { h, x: Math.round(Math.cos(a) * 11.5), z: Math.round(Math.sin(a) * 11.5) };
    });
    for (const { x, z, h } of spots) {
        c.fill(x - 1, 1, z - 1, x + 2, 1, z + 2, (px, py, pz) => (noise(px, py, pz) < 0.85 ? 'polished_deepslate' : null));
        for (let y = 2; y <= h; y++) for (const px of [x, x + 1]) for (const pz of [z, z + 1]) {
            if (y === h && h < 10 && noise(px, 3, pz) < 0.5) continue; // 斷面不平
            c.set(px, y, pz, y === 5 ? 'chiseled_deepslate' : brick(px, y, pz));
        }
        if (h === 10) {
            c.fill(x - 1, 11, z - 1, x + 2, 11, z + 2, 'polished_deepslate');
            c.set(x, 12, z, 'sea_lantern');
        }
    }
    const beam = (a, b) => {
        const steps = Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
        for (let i = 0; i <= steps; i++) {
            const x = Math.round(a.x + (b.x - a.x) * i / steps);
            const z = Math.round(a.z + (b.z - a.z) * i / steps);
            for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (!c.get(x + dx, 12, z + dz)) c.set(x + dx, 12, z + dz, brick(x + dx, 12, z + dz));
        }
    };
    beam(spots[0], spots[1]);
    beam(spots[4], spots[5]);
    // 外圍殘牆：高高低低，四個方向留出入口
    for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) {
        const d = Math.hypot(x, z);
        if (d < 15.4 || d > 16.4 || Math.abs(x) <= 2 || Math.abs(z) <= 2) continue;
        const a = Math.atan2(z, x);
        const h = Math.round(3 + 2.2 * Math.sin(a * 3 + 1) + 1.6 * Math.sin(a * 7) + noise(x, 9, z));
        for (let y = 1; y <= h; y++) c.set(x, y, z, brick(x, y, z));
    }
    // 北邊的大石門：階梯狀門框，門裡是紫色水晶封印
    c.fill(-5, 0, -17, 5, 0, -15, 'polished_deepslate');
    for (const s of [-1, 1]) {
        c.fill(Math.min(s * 3, s * 5), 1, -17, Math.max(s * 3, s * 5), 8, -15, brick);
        c.fill(s * 3, 1, -14, s * 3, 7, -14, 'polished_blackstone');
        c.set(s * 4, 5, -14, 'amethyst_block');
        c.set(s * 4, 9, -16, 'sea_lantern');
    }
    c.fill(-4, 9, -17, 4, 10, -15, (x, y, z) => (c.get(x, y, z) ? null : brick(x, y, z)));
    c.fill(-2, 8, -17, 2, 8, -15, 'polished_deepslate');
    c.fill(-2, 11, -17, 2, 11, -15, 'polished_deepslate');
    c.set(0, 12, -16, 'crying_obsidian');
    c.fill(-1, 10, -14, 1, 10, -14, 'polished_blackstone');
    c.set(0, 9, -14, 'amethyst_block');
    c.fill(-2, 1, -16, 2, 7, -16, (x, y) => (x === 0 && y === 4 ? 'sea_lantern' : noise(x, y, 5) < 0.25 ? 'crying_obsidian' : noise(x, y, 5) < 0.6 ? 'magenta_stained_glass' : 'purple_stained_glass'));
    // 倒下的石柱
    c.fill(6, 1, 3, 7, 2, 7, (x, y, z) => (noise(x, y, z) < 0.88 ? 'deepslate' : null), { axis: 'z' });
    // 散落的碎石
    for (const [x, z] of [[-7, 6], [-6, 6], [-7, 7], [7, -6], [8, -6], [-9, 2], [4, 9], [3, 12], [-3, 11], [-12, 4]]) c.set(x, 1, z, brick(x, 5, z));
    c.set(-7, 2, 6, 'moss_block');
    return c;
}

module.exports = [
    { file: '01_茶屋庭院', description: '日式茶屋、緣側、枯山水、櫻花樹', build: teaHouse },
    { file: '02_紅色神社', description: '鳥居、參道、本殿', build: shrine },
    { file: '03_三重塔', description: '三層佛塔，中間有梯子可以爬上去', build: pagoda },
    { file: '04_地底水晶廢墟', description: '全部完整方塊，BOT 可以整座蓋', build: ruins },
    { file: '05_掃把女孩雕像', description: '大型立體人物，中空，全部完整方塊', build: () => broomGirl() },
    { file: '05_掃把女孩雕像_v2流淚', description: '第二版：閉著眼睛流眼淚', build: () => broomGirl({ crying: true }) }
];
