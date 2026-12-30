const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nbt = require('prismarine-nbt');
const { Vec3 } = require('vec3');
const sortMap = require('./sortMap');
const shulker = require('./shulker');
const sorter = require('./sortItems');

const LAYOUT_SINGLE = { ...sorter.SORT_DEFAULTS, ORIGIN: [100, 40, 200], FACING: 'north', ROW_DIR: 'east', NEXT_ROW_DIR: 'south', SPACING: 2, ROW_SPACING: 3, PER_ROW: 3, ROWS: 2 };

const LAYOUT = LAYOUT_SINGLE;

/** 1.20.4 界伏盒物品的 NBT：contents = [['cobblestone', 64], ...]。 */
function shulkerItem(contents, name = 'shulker_box') {
    if (contents.length === 0) return { name, count: 1 };
    const entries = contents.map(([id, count], slot) => ({ Slot: nbt.byte(slot), id: nbt.string(`minecraft:${id}`), Count: nbt.byte(count) }));
    return { name, count: 1, nbt: nbt.comp({ BlockEntityTag: nbt.comp({ Items: nbt.list(nbt.comp(entries)) }) }) };
}

test('slotBase：同一排往東每 2 格，一排 3 個滿了往南 3 格；正面朝北', () => {
    assert.deepStrictEqual(sortMap.slotBase(LAYOUT, 0), new Vec3(100, 40, 200));
    assert.deepStrictEqual(sortMap.slotBase(LAYOUT, 2), new Vec3(104, 40, 200));
    assert.deepStrictEqual(sortMap.slotBase(LAYOUT, 4), new Vec3(102, 40, 203));
    assert.deepStrictEqual(sortMap.frontOf(LAYOUT, new Vec3(100, 40, 200)), new Vec3(100, 40, 199));
    assert.strictEqual(sortMap.totalSlots(LAYOUT), 6);
});

test('layoutProblem：沒填座標、方向寫錯、方向沒垂直、間隔太小都要說', () => {
    assert.strictEqual(sortMap.layoutProblem(LAYOUT), null);
    assert.strictEqual(sortMap.layoutProblem({ ...LAYOUT, FACING: '北', ROW_DIR: '東', NEXT_ROW_DIR: '南' }), null);
    assert.match(sortMap.layoutProblem({ ...LAYOUT, ORIGIN: null }), /ORIGIN/);
    assert.match(sortMap.layoutProblem({ ...LAYOUT, FACING: 'up' }), /FACING/);
    assert.match(sortMap.layoutProblem({ ...LAYOUT, NEXT_ROW_DIR: 'west' }), /垂直/);
    assert.match(sortMap.layoutProblem({ ...LAYOUT, FACING: 'east' }), /FACING/);
    assert.match(sortMap.layoutProblem({ ...LAYOUT, SPACING: 1 }), /大箱子/);
});

test('倉儲清單：沒有檔案是空的、存了再讀一樣、下一格跳過用過和擋住的、寫壞了丟錯不蓋掉', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sortmap-'));
    const file = path.join(dir, 'storage-map.json');
    const data = sortMap.loadMap(file);
    assert.deepStrictEqual(data, { items: {}, blocked: [] });
    data.items.cobblestone = { slot: 0, pos: [100, 40, 200], layers: 1, partial: true };
    data.blocked.push(1);
    sortMap.saveMap(file, data);
    assert.deepStrictEqual(sortMap.loadMap(file), data);
    assert.strictEqual(sortMap.nextFreeSlot(data, LAYOUT), 2);
    fs.writeFileSync(file, '{ 壞掉');
    assert.throws(() => sortMap.loadMap(file), /格式錯了/);
    for (let i = 2; i < 6; i++) data.items[`x${i}`] = { slot: i };
    assert.strictEqual(sortMap.nextFreeSlot(data, LAYOUT), -1);
});

test('shulkerContents／shulkerRoom：空盒、裝一半、混了別的東西不碰', () => {
    assert.deepStrictEqual(shulker.shulkerContents(shulkerItem([])), []);
    assert.ok(shulker.isEmptyShulker(shulkerItem([], 'red_shulker_box')));
    const half = shulkerItem([['cobblestone', 64], ['cobblestone', 10]]);
    assert.deepStrictEqual(shulker.shulkerContents(half), [{ name: 'cobblestone', count: 64 }, { name: 'cobblestone', count: 10 }]);
    assert.strictEqual(shulker.shulkerRoom(shulker.shulkerContents(half), 'cobblestone', 64), 25 * 64 + 54);
    assert.ok(shulker.holdsOnly(half, 'cobblestone'));
    assert.ok(!shulker.holdsOnly(half, 'dirt'));
    const mixed = shulkerItem([['cobblestone', 64], ['dirt', 1]]);
    assert.strictEqual(shulker.shulkerRoom(shulker.shulkerContents(mixed), 'cobblestone', 64), 0);
    const full = shulkerItem(Array.from({ length: 27 }, () => ['cobblestone', 64]));
    assert.strictEqual(shulker.shulkerRoom(shulker.shulkerContents(full), 'cobblestone', 64), 0);
    assert.strictEqual(shulker.shulkerContents({ name: 'chest' }), null);
});

test('isJunk／isSortable／supplyKind：廢裝丟、鎬鏟留著、補給品不分類', () => {
    assert.ok(sorter.isJunk({ name: 'iron_helmet' }));
    assert.ok(sorter.isJunk({ name: 'golden_sword' }));
    assert.ok(!sorter.isJunk({ name: 'iron_pickaxe' }));   // BOT 自己要用
    assert.ok(!sorter.isJunk({ name: 'diamond_sword' }));
    assert.ok(sorter.isSortable({ name: 'cobblestone' }));
    assert.ok(!sorter.isSortable({ name: 'diamond_sword' }));   // 好劍留在身上
    assert.ok(!sorter.isSortable({ name: 'netherite_sword' }));
    assert.ok(!sorter.isSortable({ name: 'cooked_beef' }));
    assert.ok(!sorter.isSortable({ name: 'iron_boots' }));
    assert.strictEqual(sorter.supplyKind({ name: 'chest' }), 'chest');
    assert.strictEqual(sorter.supplyKind({ name: 'oak_sign' }), 'sign');
    assert.strictEqual(sorter.supplyKind({ name: 'oak_hanging_sign' }), null);
    assert.strictEqual(sorter.supplyKind(shulkerItem([])), 'shulker');
    assert.strictEqual(sorter.supplyKind(shulkerItem([['dirt', 3]])), null);
    assert.ok(!sorter.isSortable(shulkerItem([['dirt', 3]]))); // 有裝東西的界伏盒不拆
});

/** 假世界：floor 那層 y=39 實心，其他空氣；blocks 可以另外放方塊。 */
function world(blocks = {}) {
    return {
        blockAt(pos) {
            const key = `${pos.x},${pos.y},${pos.z}`;
            if (blocks[key]) return { name: blocks[key], boundingBox: 'block', position: pos };
            return pos.y === 39 ? { name: 'stone', boundingBox: 'block', position: pos } : { name: 'air', boundingBox: 'empty', position: pos };
        }
    };
}

test('slotUsable：空地可以用；那疊有東西、腳下懸空、區塊沒載入都不行', () => {
    const base = new Vec3(100, 40, 200);
    assert.strictEqual(sorter.slotUsable(world(), LAYOUT, base), true);
    assert.strictEqual(sorter.slotUsable(world({ '100,42,200': 'dirt' }), LAYOUT, base), false);   // 第三層擋住
    assert.strictEqual(sorter.slotUsable(world({ '100,40,199': 'dirt' }), LAYOUT, base), false);   // 正面站不了
    const hole = world();
    const holeAt = hole.blockAt;
    hole.blockAt = (pos) => (pos.equals(new Vec3(100, 39, 200)) ? { name: 'air', boundingBox: 'empty', position: pos } : holeAt(pos));
    assert.strictEqual(sorter.slotUsable(hole, LAYOUT, base), false);
    assert.strictEqual(sorter.slotUsable({ blockAt: () => null }, LAYOUT, base), null);
});

test('shulkerSpot：先放正面那格的東邊，擋住換西邊，再擋換正前方', () => {
    const base = new Vec3(100, 40, 200);
    assert.deepStrictEqual(sorter.shulkerSpot(world(), LAYOUT, base), new Vec3(101, 40, 199));
    assert.deepStrictEqual(sorter.shulkerSpot(world({ '101,40,199': 'chest' }), LAYOUT, base), new Vec3(99, 40, 199));
    assert.deepStrictEqual(sorter.shulkerSpot(world({ '101,40,199': 'chest', '99,41,199': 'dirt' }), LAYOUT, base), new Vec3(100, 40, 198));
    assert.strictEqual(sorter.shulkerSpot(world({ '101,40,199': 'x', '99,40,199': 'x', '100,40,198': 'x' }), LAYOUT, base), null);
});

test('slotUsable：大箱子另一半（往東一格）那疊也要空、腳下實心；旁邊本來有箱子沒關係', () => {
    const base = new Vec3(100, 40, 200);
    const LAYOUT = { ...LAYOUT_SINGLE, CHEST: 'double' };
    assert.deepStrictEqual(sorter.partnerOf(LAYOUT, base), new Vec3(101, 40, 200));
    assert.strictEqual(sorter.slotUsable(world({ '101,41,200': 'dirt' }), LAYOUT, base), false); // 右半邊第二層擋住
    const hole = world();
    const holeAt = hole.blockAt;
    hole.blockAt = (pos) => (pos.equals(new Vec3(101, 39, 200)) ? { name: 'air', boundingBox: 'empty', position: pos } : holeAt(pos));
    assert.strictEqual(sorter.slotUsable(hole, LAYOUT, base), false); // 右半邊腳下懸空
    assert.strictEqual(sorter.slotUsable(world({ '99,40,200': 'chest', '102,40,200': 'chest' }), LAYOUT, base), true);
});

test('doubleProblem：兩半都是箱子而且合成了才算；單箱、不見了都要說', () => {
    const a = new Vec3(100, 40, 200);
    const b = new Vec3(101, 40, 200);
    const chests = (typeA, typeB, nameB = 'chest') => ({
        blockAt: (pos) => (pos.equals(a) ? { name: 'chest', getProperties: () => ({ type: typeA }) }
            : pos.equals(b) ? { name: nameB, getProperties: () => ({ type: typeB }) } : null)
    });
    assert.strictEqual(sorter.doubleProblem(chests('left', 'right'), a, b), null);
    assert.match(sorter.doubleProblem(chests('single', 'single'), a, b), /沒合成/);
    assert.match(sorter.doubleProblem(chests('single', null, 'air'), a, b), /不是箱子/);
});

test('layoutProblem：排距小於 2 不行', () => {
    assert.match(sortMap.layoutProblem({ ...LAYOUT, ROW_SPACING: 1 }), /ROW_SPACING/);
});

const blink = require('../core/blink');
const { EventEmitter } = require('events');

/** 假 BOT：每次 position 被設定後，下一個 physicsTick 才觸發；rejectAt 給了就在那一步送 forcedMove 拉回原位。 */
function blinkBot(blocks = {}, rejectAt = null) {
    const bot = new EventEmitter();
    const w = world(blocks);
    bot.blockAt = w.blockAt;
    let moves = 0;
    const start = new Vec3(100.5, 40, 199.5);
    let position = start.clone();
    bot.entity = {
        onGround: true,
        velocity: new Vec3(0, 0, 0),
        get position() { return position; },
        set position(value) {
            position = value;
            moves += 1;
            // 被拉回的那一步當下就送位置校正：放到下一輪的話，每 1 毫秒的 tick 可能先到，
            // BOT 以為那步走完了（電腦忙、並行跑測試時常發生，結果變成「到了之後」被拉回）
            if (rejectAt !== null && moves === rejectAt) {
                position = start.clone();
                bot.emit('forcedMove');
            }
            setImmediate(() => bot.emit('physicsTick'));
        }
    };
    // 沒移動的 tick 也要觸發（等伺服器反應那幾 tick）
    const ticker = setInterval(() => bot.emit('physicsTick'), 1);
    bot.stop = () => clearInterval(ticker);
    return bot;
}

test('blinkProblem：同高度直線沒擋才行；有牆、不同高度、終點懸空都不行', () => {
    const from = new Vec3(100.5, 40, 199.5);
    assert.strictEqual(blink.blinkProblem(world(), from, new Vec3(110.5, 40, 199.5)), null);
    assert.match(blink.blinkProblem(world({ '105,41,199': 'stone' }), from, new Vec3(110.5, 40, 199.5)), /擋著/);
    assert.match(blink.blinkProblem(world(), from, new Vec3(110.5, 41, 199.5)), /高度/);
    const noFloor = world();
    const at = noFloor.blockAt;
    noFloor.blockAt = (pos) => (pos.equals(new Vec3(110, 39, 199)) ? { name: 'air', boundingBox: 'empty', position: pos } : at(pos));
    assert.match(blink.blinkProblem(noFloor, from, new Vec3(110.5, 40, 199.5)), /腳下/);
});

test('blinkTo：一 tick 最多 8 格分段到；伺服器拉回就失敗、記下來之後不再瞬移', async () => {
    const ok = blinkBot();
    blink.blinkState.rejected = false;
    const result = await blink.blinkTo(ok, new Vec3(116.5, 40, 199.5));
    ok.stop();
    assert.ok(result.ok);
    assert.strictEqual(ok.entity.position.x, 116.5);

    const bad = blinkBot({}, 1);
    const pulled = await blink.blinkTo(bad, new Vec3(116.5, 40, 199.5));
    assert.ok(!pulled.ok && pulled.rejected);
    blink.markRejected('測試', '拉回');
    assert.ok(!blink.blinkState.rejected && !blink.blinkState.disabled); // 被拉回一次：不暫停，照樣瞬移
    bad.stop();
    blink.blinkState.rejected = false;
});

test('blinkTo：伺服器有送位置校正才算拉回（說第幾步、被放到哪）；伺服器沒說話、只是沒停在目標不算拉回', async () => {
    const bad = blinkBot({}, 2);
    const pulled = await blink.blinkTo(bad, new Vec3(116.5, 40, 199.5));
    bad.stop();
    assert.ok(pulled.rejected);
    assert.match(pulled.reason, /第 2\/2 步伺服器把位置改成 \(100\.5, 40\.0, 199\.5\)/);

    const pushed = blinkBot();
    const target = new Vec3(116.5, 40, 199.5);
    const setter = Object.getOwnPropertyDescriptor(pushed.entity, 'position').set;
    Object.defineProperty(pushed.entity, 'position', {
        get: Object.getOwnPropertyDescriptor(pushed.entity, 'position').get,
        set: (value) => setter(value.equals(target) ? new Vec3(116.5, 40, 198.5) : value) // 到了被推開一格
    });
    const result = await blink.blinkTo(pushed, target);
    pushed.stop();
    assert.ok(!result.ok && !result.rejected);
    assert.match(result.reason, /沒停在目標（伺服器沒拉回）.*差 1\.0 格/);
});

test('blinkAlongPoints：沿路線跳到最遠能直接到的點；遇到牆角轉彎分兩段跳', async () => {
    blink.blinkState.rejected = false;
    // 從 (100.5, 40, 199.5) 往東 6 格再往南 6 格；(106,*,199) 東邊是牆，轉角那格 (106,40,199) 本身是空的
    const bot = blinkBot({ '102,40,200': 'stone', '102,41,200': 'stone' }); // 擋住斜線捷徑
    const points = [];
    for (let x = 101; x <= 106; x++) points.push(new Vec3(x + 0.5, 40, 199.5));
    for (let z = 200; z <= 205; z++) points.push(new Vec3(106.5, 40, z + 0.5));
    const result = await blink.blinkAlongPoints(bot, points);
    bot.stop();
    assert.strictEqual(result.index, points.length);
    assert.ok(result.count >= 2);
    assert.deepStrictEqual(bot.entity.position, new Vec3(106.5, 40, 205.5));
});

test('markRejected：被拉回不暫停（多半是 LAG）；10 分鐘內 10 次印提醒照樣瞬移，20 次才這次開機關掉', () => {
    blink.blinkState.rejected = false;
    const logs = [];
    const log = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    let told = '';
    try {
        for (let i = 1; i <= 19; i++) blink.markRejected('測試', '拉回', (text) => { told = text; });
    } finally {
        console.log = log;
    }
    assert.ok(!blink.blinkState.rejected && !blink.blinkState.disabled); // 19 次還是照樣瞬移
    assert.strictEqual(logs.filter((t) => /被拉回 10 次，可能是 LAG/.test(t)).length, 1);
    assert.strictEqual(told, '');
    blink.markRejected('測試', '拉回', (text) => { told = text; });
    assert.ok(blink.blinkState.disabled && blink.blinkState.rejected);
    assert.match(told, /20 次/);
    blink.blinkState.rejected = false;
    assert.ok(!blink.blinkState.rejected && blink.blinkState.pulls.length === 0);
});

const corner = require('./corner');

/** 假世界：y=39 是地板，marks 是 L 型標記；embedded 的話標記嵌在地板（y=39），不然擺在地板上（y=40）。 */
function cornerWorld(marks, { embedded = false, walls = {} } = {}) {
    const markSet = new Set(marks.map((p) => p.toString()));
    return {
        blockAt(pos) {
            if (markSet.has(pos.toString())) return { name: 'emerald_block', boundingBox: 'block', position: pos };
            if (walls[`${pos.x},${pos.z}`] && pos.y >= 40) return { name: 'stone', boundingBox: 'block', position: pos };
            if (Math.abs(pos.x) > 200 || Math.abs(pos.z) > 200) return { name: 'stone', boundingBox: 'block', position: pos };
            if (pos.y === 39) return { name: 'stone', boundingBox: 'block', position: pos };
            return { name: 'air', boundingBox: 'empty', position: pos };
        }
    };
}
const lShape = (y, longLen = 4, shortLen = 2) => {
    const marks = [new Vec3(0, y, 0)];
    for (let i = 1; i <= longLen; i++) marks.push(new Vec3(i, y, 0));   // 長邊往東
    for (let i = 1; i <= shortLen; i++) marks.push(new Vec3(0, y, i));  // 短邊往南
    return marks;
};

test('analyzeL：找到轉角，長邊是一排的方向、短邊是換排的方向；一樣長、兩個 L、排不成 L 都要說', () => {
    const found = corner.analyzeL(lShape(40));
    assert.deepStrictEqual([found.corner, found.row, found.next], [new Vec3(0, 40, 0), 'east', 'south']);
    assert.match(corner.analyzeL(lShape(40, 3, 3)).problem, /一樣長/);
    assert.match(corner.analyzeL([new Vec3(0, 40, 0), new Vec3(1, 40, 0), new Vec3(2, 40, 0)]).problem, /排不出 L/);
    assert.match(corner.analyzeL([...lShape(40), ...lShape(40).map((p) => p.offset(20, 0, 20))]).problem, /2 個/);
    assert.match(corner.analyzeL([]).problem, /找不到/);
});

test('layoutFromCorner：L 擺在地板上 → 第一個箱子在轉角斜對面；嵌在地板裡 → 在轉角上面；量空地算一排幾個、幾排', () => {
    const s = { ...sorter.SORT_DEFAULTS, CHEST: 'double', SPACING: 3, ROW_SPACING: 3, MAX_LAYERS: 3 };
    // 往東 x=1..17 空著（x=18 有牆）→ 17 格 → (17-2)/3+1 = 6 個；往南 z=1..11（z=12 有牆）→ 11 格 → 4 排
    const walls = {};
    for (let z = -5; z <= 30; z++) walls[`18,${z}`] = true;
    for (let x = -5; x <= 30; x++) walls[`${x},12`] = true;
    const onFloor = corner.layoutFromCorner(cornerWorld(lShape(40), { walls }), lShape(40), s);
    assert.deepStrictEqual(onFloor.layout, { ORIGIN: [1, 40, 1], FACING: 'south', ROW_DIR: 'east', NEXT_ROW_DIR: 'south', PER_ROW: 6, ROWS: 4 });
    assert.match(onFloor.info, /擺在地板上/);
    assert.strictEqual(sortMap.layoutProblem({ ...s, ...onFloor.layout }), null);

    const inFloor = corner.layoutFromCorner(cornerWorld(lShape(39), { embedded: true, walls }), lShape(39), s);
    assert.deepStrictEqual(inFloor.layout.ORIGIN, [0, 40, 0]);
    assert.match(inFloor.info, /嵌在地板裡/);

    const limited = corner.layoutFromCorner(cornerWorld(lShape(40), { walls }), lShape(40), s, { perRow: 2, rows: 9 });
    assert.deepStrictEqual([limited.layout.PER_ROW, limited.layout.ROWS], [2, 4]);
});

test('layoutFromCorner：倉庫已經放了箱子（換電腦重新 sortsetup），箱子佔的格子也算可以放，量出來跟空倉庫一樣', () => {
    const s = { ...sorter.SORT_DEFAULTS, CHEST: 'double', SPACING: 3, ROW_SPACING: 3, MAX_LAYERS: 3 };
    const walls = {};
    for (let z = -5; z <= 30; z++) walls[`18,${z}`] = true;
    for (let x = -5; x <= 30; x++) walls[`${x},12`] = true;
    const world = cornerWorld(lShape(40), { walls });
    const empty = world.blockAt.bind(world);
    // 第一格疊了兩層箱子、旁邊幾格也有箱子
    const chests = new Set(['1,40,1', '1,41,1', '2,40,1', '4,40,1', '1,40,4']);
    const filled = { blockAt: (pos) => (chests.has(`${pos.x},${pos.y},${pos.z}`) ? { name: 'chest', boundingBox: 'block', position: pos } : empty(pos)) };
    const result = corner.layoutFromCorner(filled, lShape(40), s);
    assert.ok(result.layout, result.problem);
    assert.deepStrictEqual(result.layout, { ORIGIN: [1, 40, 1], FACING: 'south', ROW_DIR: 'east', NEXT_ROW_DIR: 'south', PER_ROW: 6, ROWS: 4 });
    // 第一格上面卡著石頭還是放不了
    const blocked = { blockAt: (pos) => (pos.x === 1 && pos.y === 41 && pos.z === 1 ? { name: 'stone', boundingBox: 'block', position: pos } : empty(pos)) };
    assert.match(corner.layoutFromCorner(blocked, lShape(40), s).problem, /放不了/);
});

test('fitCount：每個佔 2 格（小箱子 1 格）、每隔 spacing 一個', () => {
    assert.deepStrictEqual([0, 1, 2, 4, 5, 29].map((n) => corner.fitCount(n, 3)), [0, 0, 1, 1, 2, 10]);
    assert.deepStrictEqual([0, 1, 2, 3, 19].map((n) => corner.fitCount(n, 2, 1)), [0, 1, 1, 2, 10]);
});

test('小箱子模式（預設）：只看自己那疊，旁邊那格擋住沒關係；設定檢查 CHEST 要寫對', () => {
    assert.strictEqual(sorter.SORT_DEFAULTS.CHEST, 'single');
    assert.ok(!sorter.useDouble(sorter.SORT_DEFAULTS));
    const base = new Vec3(100, 40, 200);
    assert.strictEqual(sorter.slotUsable(world({ '101,41,200': 'dirt' }), LAYOUT_SINGLE, base), true);
    assert.strictEqual(sorter.slotUsable(world({ '100,41,200': 'dirt' }), LAYOUT_SINGLE, base), false);
    assert.strictEqual(sortMap.layoutProblem({ ...LAYOUT_SINGLE, CHEST: 'double' }), null);
    assert.match(sortMap.layoutProblem({ ...LAYOUT_SINGLE, CHEST: 'big' }), /CHEST/);
    assert.match(sortMap.layoutProblem({ ...LAYOUT_SINGLE, SPACING: 1 }), /合成大箱子/);
});

test('layoutFromCorner：小箱子每個佔 1 格寬、一排箱子一排走道', () => {
    const s = { ...sorter.SORT_DEFAULTS, MAX_LAYERS: 3 };
    // 往東 x=1..19（x=20 有牆）→ 19 格 → (19-1)/2+1 = 10 個；往南 z=1..20（z=21 有牆）→ 20 格 → (20-2)/2+1 = 10 排
    const walls = {};
    for (let z = -5; z <= 30; z++) walls[`20,${z}`] = true;
    for (let x = -5; x <= 30; x++) walls[`${x},21`] = true;
    const result = corner.layoutFromCorner(cornerWorld(lShape(40), { walls }), lShape(40), s);
    assert.deepStrictEqual([result.layout.PER_ROW, result.layout.ROWS], [10, 10]);
    assert.doesNotMatch(result.info, /大箱子/);
});

// ── 原木箱 + 工作台自己做儲物箱、告示牌 ──

test('woodNeed：做幾份要幾片木板、扣掉身上的還要幾個原木（一個原木 4 片）', () => {
    assert.deepStrictEqual(sorter.woodNeed(2, 8, 0), { planks: 16, logs: 4 });
    assert.deepStrictEqual(sorter.woodNeed(1, 6, 2), { planks: 4, logs: 1 });
    assert.deepStrictEqual(sorter.woodNeed(1, 6, 10), { planks: 0, logs: 0 });
    assert.deepStrictEqual(sorter.woodNames({ CRAFT_WOOD: 'cherry' }), { log: 'cherry_log', planks: 'cherry_planks', sign: 'cherry_sign' });
});

/**
 * 假的原木箱和工作台。合成照遊戲的樣子：一次把身上能用的材料用光（做木棍會把木板全做成木棍）。
 * @returns {{ctx: object, bag: Map<string, number>, box: Map<string, number>, restore: () => void}}
 */
function woodWorld(boxItems, bagItems = {}) {
    const bag = new Map(Object.entries(bagItems));
    const box = new Map(Object.entries(boxItems));
    const bot = {
        inventory: { items: () => [...bag].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })), emptySlotCount: () => 20 },
        registry: { itemsByName: { chest: { stackSize: 64 }, cherry_sign: { stackSize: 16 } } }
    };
    const add = (name, n) => bag.set(name, (bag.get(name) || 0) + n);
    const saved = { ...sorter.deps };
    sorter.deps.takeFromWoodBox = async (ctx, predicate, amount) => {
        let got = 0;
        for (const [name, have] of box) {
            if (got >= amount || !predicate({ name, count: have })) continue;
            const take = Math.min(have, amount - got);
            box.set(name, have - take);
            add(name, take);
            got += take;
        }
        return got;
    };
    sorter.deps.craftAtTable = async (ctx, product, allowed) => {
        const n = (name) => (allowed.includes(name) ? bag.get(name) || 0 : 0);
        let crafts = 0;
        if (product === 'cherry_planks') { crafts = n('cherry_log'); add('cherry_log', -crafts); add('cherry_planks', crafts * 4); }
        if (product === 'stick') { crafts = Math.floor(n('cherry_planks') / 2); add('cherry_planks', -crafts * 2); add('stick', crafts * 4); }
        if (product === 'cherry_sign') { crafts = Math.min(Math.floor(n('cherry_planks') / 6), n('stick')); add('cherry_planks', -crafts * 6); add('stick', -crafts); add('cherry_sign', crafts * 3); }
        if (product === 'chest') { crafts = Math.floor(n('cherry_planks') / 8); add('cherry_planks', -crafts * 8); add('chest', crafts); }
        return crafts;
    };
    sorter.deps.returnWood = async () => {};
    const ctx = { bot, s: sorter.SORT_DEFAULTS, isActive: () => true, places: { wood: new Vec3(0, 40, 0), table: new Vec3(1, 40, 0) }, woodExtra: {} };
    return { ctx, bag, box, restore: () => Object.assign(sorter.deps, saved) };
}

test('supplyFromWood：原木箱沒有現成的 → 一次做一組（告示牌 16、儲物箱 64），每段只拿那段要的原木；身上別種木板不拿', async () => {
    const { ctx, bag, box, restore } = woodWorld({ cherry_log: 300 }, { oak_planks: 10 });
    try {
        assert.strictEqual(await sorter.supplyFromWood(ctx, 'sign', 1), null);
        // 一組 16 個 = 6 份（18 個）：木棍 1 原木 → 8 根（用 6）；告示牌 36 片 = 9 原木
        assert.strictEqual(bag.get('cherry_sign'), 18);
        assert.strictEqual(bag.get('stick'), 2);
        assert.strictEqual(box.get('cherry_log'), 290);

        assert.strictEqual(await sorter.supplyFromWood(ctx, 'chest', 2), null);
        // 一組 64 個 = 512 片木板 = 128 原木
        assert.strictEqual(bag.get('chest'), 64);
        assert.strictEqual(box.get('cherry_log'), 162);
        assert.strictEqual(bag.get('oak_planks'), 10); // 身上要分類的別種木板不拿來用
    } finally {
        restore();
    }
});

test('supplyFromWood：原木箱有上次多做的就先拿，夠了就不做；原木不夠做一整組就用拿到的做；沒原木、沒工作台要說', async () => {
    const ready = woodWorld({ chest: 1, cherry_sign: 2, cherry_log: 64 });
    try {
        assert.strictEqual(await sorter.supplyFromWood(ready.ctx, 'sign', 2), null);
        assert.strictEqual(ready.box.get('cherry_log'), 64); // 現成的夠，不用做
        assert.strictEqual(await sorter.supplyFromWood(ready.ctx, 'chest', 1), null);
        assert.strictEqual(ready.bag.get('chest'), 1);
        assert.strictEqual(ready.box.get('cherry_log'), 64); // 現成的 1 個剛好，不用做
    } finally {
        ready.restore();
    }

    const few = woodWorld({ cherry_log: 10 });
    try {
        // 要 2 個、原木只夠 5 個：一整組做不成，改做這次要的（遊戲合成會把拿到的木板用完 → 5 個，多的收尾放回去）
        assert.strictEqual(await sorter.supplyFromWood(few.ctx, 'chest', 2), null);
        assert.strictEqual(few.bag.get('chest'), 5);
        assert.strictEqual(few.box.get('cherry_log'), 0);
    } finally {
        few.restore();
    }

    const empty = woodWorld({});
    try {
        assert.match(await sorter.supplyFromWood(empty.ctx, 'chest', 2), /沒有(櫻花木原木|cherry_log)了/);
        empty.ctx.places.table = null;
        assert.match(await sorter.supplyFromWood(empty.ctx, 'chest', 2), /找不到工作台/);
    } finally {
        empty.restore();
    }
});

test('batchSize：儲物箱一組 64（背包空格不夠就少做，至少做這次缺的），告示牌一組 16', () => {
    assert.strictEqual(sorter.batchSize('chest', 1, 64, 20), 64);
    assert.strictEqual(sorter.batchSize('chest', 1, 64, 4), 16);  // 空 4 格、留 2 格 → 2 疊木板 = 16 個
    assert.strictEqual(sorter.batchSize('chest', 3, 64, 2), 3);   // 沒空間也至少做這次要的
    assert.strictEqual(sorter.batchSize('sign', 1, 16, 20), 16);
});

test('pickStash：背包太滿時挑疊數最少的整種暫放，湊到空出要的格數；木頭材料不挑', () => {
    const bag = [
        { name: 'end_stone_bricks', count: 64 }, { name: 'end_stone_bricks', count: 64 }, { name: 'end_stone_bricks', count: 64 },
        { name: 'carrot', count: 64 }, { name: 'carrot', count: 33 },
        { name: 'leather', count: 2 }, { name: 'rotten_flesh', count: 1 }, { name: 'stick', count: 3 }
    ];
    const picked = sorter.pickStash(bag, 3, sorter.woodNames({ CRAFT_WOOD: 'cherry' }));
    assert.deepStrictEqual(picked.map((g) => g.name), ['leather', 'rotten_flesh', 'carrot']);
    assert.deepStrictEqual(picked.find((g) => g.name === 'carrot'), { name: 'carrot', count: 97, stacks: 2 });
    assert.deepStrictEqual(sorter.pickStash(bag, 0, sorter.woodNames({ CRAFT_WOOD: 'cherry' })), []);
});

// ── 佇列區：界伏盒分三種、拆盒的空地、沒有建造權限的提示 ──

test('packedName／isMixedShulker：只裝一種可分類物品的整盒存；混裝、裝廢裝備要拆；空盒是補給', () => {
    const packed = shulkerItem([['cobblestone', 64], ['cobblestone', 20]]);
    const mixed = shulkerItem([['cobblestone', 64], ['dirt', 3]], 'red_shulker_box');
    const junk = shulkerItem([['iron_sword', 1], ['iron_sword', 1]]);
    const empty = shulkerItem([]);
    assert.strictEqual(sorter.packedName(packed), 'cobblestone');
    assert.strictEqual(sorter.isMixedShulker(packed), false);
    assert.strictEqual(sorter.packedName(mixed), null);
    assert.strictEqual(sorter.isMixedShulker(mixed), true);
    assert.strictEqual(sorter.isMixedShulker(junk), true);
    assert.strictEqual(sorter.isMixedShulker(empty), false);
    assert.strictEqual(sorter.supplyKind(empty), 'shulker');
    assert.strictEqual(sorter.packedName({ name: 'dirt', count: 5 }), null);
});

test('openSpot：找 BOT 旁邊最近、這格和上面空、下面實心的位置；BOT 站的那格不算', () => {
    const w = world({ '101,40,200': 'stone' });
    const bot = { blockAt: w.blockAt, entity: { position: new Vec3(100.5, 40, 200.5) } };
    const spot = sorter.openSpot(bot);
    assert.ok(spot);
    assert.ok(!spot.equals(new Vec3(100, 40, 200)) && !spot.equals(new Vec3(101, 40, 200)));
    assert.strictEqual(spot.y, 40);
    assert.ok(Math.abs(spot.x - 100) <= 1 && Math.abs(spot.z - 200) <= 1);
    assert.strictEqual(sorter.openSpot({ blockAt: () => ({ name: 'stone', boundingBox: 'block' }), entity: { position: new Vec3(0.5, 40, 0.5) } }), null);
});

test('withDenial：放方塊前幾秒伺服器說沒有許可，錯誤就附上，提醒給 BOT 建造權限', () => {
    const ctx = { bot: { username: 'HIRO_NAGA' }, denial: () => '[領地] 您沒有 HIRO_QQX 的許可在這裡建造。' };
    assert.match(sorter.withDenial(ctx, '放箱子失敗'), /放箱子失敗。伺服器說：「\[領地\].*」→ 請在領地給 HIRO_NAGA 建造權限/);
    assert.strictEqual(sorter.withDenial({ bot: {}, denial: () => null }, '放箱子失敗'), '放箱子失敗');
});

test('missingSigns：清單裡的箱子正面沒告示牌的才算；區塊沒載入、箱子不見了不算', () => {
    const data = { items: {
        cobblestone: { pos: [100, 40, 200] },  // 正面 (100,40,199) 是空氣 → 缺
        dirt: { pos: [102, 40, 200] },         // 正面有告示牌
        sand: { pos: [104, 40, 200] },         // 箱子不見了
        gravel: { pos: [500, 40, 200] }        // 區塊沒載入
    } };
    const w = world({ '100,40,200': 'chest', '102,40,200': 'chest', '102,40,199': 'oak_wall_sign' });
    const bot = { blockAt: (pos) => (pos.x >= 500 ? null : w.blockAt(pos)) };
    assert.deepStrictEqual(sorter.missingSigns(bot, LAYOUT, data).map((m) => m.name), ['cobblestone']);
});

test('missingSigns：告示牌沒寫字也算（blank）；有字的、還不知道內容的不算', () => {
    const data = { items: {
        stone: { pos: [100, 40, 200] },   // 空白告示牌 → 缺
        dirt: { pos: [102, 40, 200] },    // 有字
        sand: { pos: [104, 40, 200] }     // 還沒收到告示牌內容（沒有 entity）
    } };
    const signs = {
        '100,40,199': { signText: '', entity: {} },
        '102,40,199': { signText: '泥土 dirt 自動分類', entity: {} },
        '104,40,199': { signText: '' }
    };
    const bot = { blockAt: (pos) => {
        const key = `${pos.x},${pos.y},${pos.z}`;
        if (signs[key]) return { name: 'cherry_wall_sign', position: pos, ...signs[key] };
        return { name: pos.z === 200 ? 'chest' : 'air', position: pos };
    } };
    assert.deepStrictEqual(sorter.missingSigns(bot, LAYOUT, data), [{ name: 'stone', base: new Vec3(100, 40, 200), blank: true }]);
});

test('placeSign：正面已經有一塊空白告示牌 → 先敲掉再貼新的寫字，讀回來有字才算貼上', async () => {
    const base = new Vec3(100, 40, 200);
    const front = new Vec3(100, 40, 199).toString();
    const world = new Map([[front, { name: 'cherry_wall_sign', signText: '' }]]);
    const bot = {
        inventory: { items: () => [{ name: 'cherry_sign', count: 3 }] },
        blockAt: (pos) => {
            const b = world.get(pos.toString());
            return b ? { ...b, entity: {}, position: pos } : { name: 'air', position: pos };
        },
        updateSign: (block, text) => { world.set(front, { name: 'cherry_wall_sign', signText: text.replace(/\n/g, ' ') }); }
    };
    const calls = [];
    const saved = { ...sorter.deps };
    const savedTiming = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { signRetryWaitMs: 1, signEditWaitMs: 1, signVerifyMs: 50 });
    Object.assign(sorter.deps, {
        syncInventory: async () => {},
        digBlock: async () => { calls.push('dig'); world.delete(front); },
        placeItem: async () => { calls.push('place'); world.set(front, { name: 'cherry_wall_sign', signText: '' }); }
    });
    const ctx = { bot, s: LAYOUT, isActive: () => true, notes: [] };
    const log = console.log;
    console.log = () => {};
    try {
        assert.strictEqual(await sorter.placeSign(ctx, base, 'smooth_basalt'), true);
    } finally {
        console.log = log;
        Object.assign(sorter.deps, saved);
        Object.assign(sorter.SORT_TIMING, savedTiming);
    }
    assert.deepStrictEqual(calls, ['dig', 'place']);
    assert.match(world.get(front).signText, /smooth_basalt/);
});

test('倉儲清單：放在地上還沒敲回來的界伏盒（placedShulkers）存了再讀還在，沒有就不寫', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sortmap-'));
    const file = path.join(dir, 'storage-map.json');
    const data = sortMap.loadMap(file);
    assert.strictEqual(data.placedShulkers, undefined);
    data.placedShulkers = [[-1996, 26, 4586]];
    sortMap.saveMap(file, data);
    assert.deepStrictEqual(sortMap.loadMap(file).placedShulkers, [[-1996, 26, 4586]]);
});

test('placeShulker：伺服器沒回應放置、地圖也沒更新，但背包的界伏盒少了 → 算放下了，地圖補上界伏盒', async () => {
    const saved = { ...sorter.deps };
    const spot = new Vec3(-1996, 26, 4586);
    const set = new Map();
    let bag = [{ name: 'shulker_box', count: 1, slot: 10 }, { name: 'shulker_box', count: 1, slot: 11 }];
    const w = world();
    const bot = {
        inventory: { items: () => bag },
        registry: { blocksByName: { shulker_box: { defaultState: 9999 } } },
        world: { setBlockStateId: (pos, id) => set.set(pos.toString(), id) },
        blockAt: (pos) => (set.has(pos.toString()) ? { name: 'shulker_box', boundingBox: 'block', position: pos } : w.blockAt(pos))
    };
    const ctx = { bot, map: { items: {} }, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sortmap-')), 'm.json') };
    try {
        sorter.deps.lagCheckMs = 0;
        sorter.deps.placeItem = async () => { throw new Error('Server did not answer the placement'); };
        sorter.deps.syncInventory = async () => { bag = bag.slice(1); }; // 伺服器說：界伏盒少了一個
        assert.strictEqual(await sorter.placeShulker(ctx, { name: 'shulker_box' }, spot), null);
        assert.strictEqual(set.get(spot.toString()), 9999);
        assert.deepStrictEqual(ctx.map.placedShulkers, [[-1996, 26, 4586]]); // 記著，敲回來才拿掉

        // 背包沒少：真的沒放下 → 回傳原因、從清單拿掉
        set.clear();
        sorter.deps.syncInventory = async () => {};
        assert.match(await sorter.placeShulker(ctx, { name: 'shulker_box' }, new Vec3(0, 40, 0)), /放界伏盒失敗/);
        assert.deepStrictEqual(ctx.map.placedShulkers, [[-1996, 26, 4586]]);
    } finally {
        Object.assign(sorter.deps, saved);
    }
});

test('planStep：盒裝混搭散裝——空格過半放散裝、剩一半以下裝界伏盒、界伏盒過半往上疊一層', () => {
    const layer = (empty, shulkers = 0) => ({ size: 27, empty, shulkers });
    assert.strictEqual(sorter.planStep([layer(27)], 3, false), 'loose');          // 新箱子：散裝
    assert.strictEqual(sorter.planStep([layer(14)], 3, false), 'loose');          // 還剩一半以上
    assert.strictEqual(sorter.planStep([layer(13)], 3, false), 'pack');           // 剩一半以下：裝界伏盒
    assert.strictEqual(sorter.planStep([layer(10, 14)], 3, false), 'add-layer');  // 界伏盒過半：往上疊放散裝
    assert.strictEqual(sorter.planStep([layer(0, 27), layer(10, 14), layer(5, 20)], 3, false), 'pack'); // 疊滿 3 層了：照裝
    assert.strictEqual(sorter.planStep([layer(0, 27), layer(20, 7)], 3, false), 'loose'); // 下層全是盒子，上層放散裝
    // 身上有裝好的界伏盒：有空格就放；都滿了往上疊；疊滿了就是滿了
    assert.strictEqual(sorter.planStep([layer(3, 24)], 3, true), 'deposit-box');
    assert.strictEqual(sorter.planStep([layer(0, 27)], 3, true), 'add-layer');
    assert.strictEqual(sorter.planStep([layer(0, 27), layer(0, 27), layer(0, 27)], 3, true), 'full');
    // 下面的層放滿界伏盒才往上：第 1 層沒空格但還有散裝，先拿散裝騰位置，不放第 2 層（12/30 實測第 1 層一半散裝就開始放第 2 層）
    const mixed = (empty, shulkers, loose) => ({ size: 27, empty, shulkers, loose });
    assert.strictEqual(sorter.planStep([mixed(0, 14, 13), mixed(20, 0, 7)], 3, true), 'make-room');
    assert.strictEqual(sorter.planStep([mixed(0, 14, 13)], 3, true), 'make-room');
    assert.strictEqual(sorter.planStep([mixed(0, 14, 13), mixed(0, 14, 13), mixed(0, 14, 13)], 3, true), 'make-room'); // 3 層都塞滿也還能換
    assert.strictEqual(sorter.planStep([mixed(0, 27, 0), mixed(5, 15, 7)], 3, true), 'deposit-box');
    assert.strictEqual(sorter.planStep([mixed(2, 14, 11), mixed(20, 0, 7)], 3, true), 'deposit-box'); // 第 1 層還有空格就直接放
});

test('openSpot／shulkerSpot：BOT 沒站在格子中央，身體壓到的隔壁格不選（伺服器不准放在有人的地方）', () => {
    const w = world();
    // 站在 (100, 40, 200) 那格靠西邊（x = 100.15）：身體壓到 x = 99 那排
    const bot = { blockAt: w.blockAt, entity: { position: new Vec3(100.15, 40, 200.5) } };
    const spot = sorter.openSpot(bot);
    assert.ok(spot && spot.x !== 99 && !(spot.x === 100 && spot.z === 200));
    // 試過的不再選
    assert.ok(!sorter.openSpot(bot, [spot]).equals(spot));
    // 裝東西的界伏盒位置：正面那格東邊被 BOT 壓到就換西邊
    const base = new Vec3(100, 40, 200);
    const near = { blockAt: w.blockAt, entity: { position: new Vec3(100.85, 40, 199.5) } };
    assert.deepStrictEqual(sorter.shulkerSpot(near, LAYOUT, base), new Vec3(99, 40, 199));
});

test('sortcheck：找出箱子上面的立式告示牌；擋住的格子現在空了就重新開放；拆盒不選箱子上面那格', () => {
    const data = { items: { cobblestone: { pos: [100, 40, 200], layers: 1 }, dirt: { pos: [102, 40, 200], layers: 2 } } };
    const w = world({ '100,40,200': 'chest', '100,41,200': 'cherry_sign', '102,40,200': 'chest', '102,41,200': 'chest', '102,42,200': 'cherry_wall_sign' });
    assert.deepStrictEqual(sorter.straySigns(w, LAYOUT, data).map(String), [String(new Vec3(100, 41, 200))]);

    // 第 1 格（102,40,200）之前被記成擋住；第 2 格（104,40,200）還有東西擋著
    const ctx = { bot: world({ '104,41,200': 'dirt' }), s: LAYOUT, map: { items: {}, blocked: [1, 2] }, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sortmap-')), 'm.json') };
    assert.deepStrictEqual(sorter.unblockSlots(ctx), [1]);
    assert.deepStrictEqual(ctx.map.blocked, [2]);

    // 拆盒找空地：BOT 旁邊有個箱子，箱子上面那格不選
    const nearChest = world({ '101,40,200': 'chest' });
    const bot = { blockAt: nearChest.blockAt, entity: { position: new Vec3(100.5, 40, 200.5) } };
    for (let i = 0; i < 5; i++) {
        const spot = sorter.openSpot(bot, i === 0 ? [] : [sorter.openSpot(bot)]);
        assert.ok(!(spot.x === 101 && spot.y === 41 && spot.z === 200));
    }
});

test('blinkProblem：照方塊真正的形狀算——貼著箱子站（箱子每邊小 1/16）不算擋住', () => {
    const chestShape = [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]];
    const blocks = {};
    for (let x = 95; x <= 120; x++) blocks[`${x},40,198`] = { name: 'chest', boundingBox: 'block', shapes: chestShape };
    const bot = {
        blockAt(pos) {
            const b = blocks[`${pos.x},${pos.y},${pos.z}`];
            if (b) return { ...b, position: pos };
            return pos.y === 39 ? { name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], position: pos } : { name: 'air', boundingBox: 'empty', shapes: [], position: pos };
        }
    };
    // 站在 z = 199.25：身體到 198.96，碰到「整格」的話會擋住，但箱子只到 198.9375
    const from = new Vec3(100.5, 40, 199.25);
    assert.strictEqual(blink.blinkProblem(bot, from, new Vec3(110.5, 40, 199.25)), null);
    // 真的撞進箱子還是擋住
    assert.match(blink.blinkProblem(bot, from, new Vec3(110.5, 40, 198.8)), /擋著/);
});

test('slotProblem：說出是哪一格什麼方塊擋住', () => {
    const base = new Vec3(100, 40, 200);
    assert.strictEqual(sorter.slotProblem(world(), LAYOUT, base), null);
    assert.match(sorter.slotProblem(world({ '100,41,200': 'deepslate' }), LAYOUT, base), /箱子位置 \(100, 41, 200\) 有 deepslate/);
    assert.match(sorter.slotProblem(world({ '100,40,199': 'stone' }), LAYOUT, base), /前面站的地方/);
});

test('slotUsable：光源方塊（light）當空氣，箱子放得下', () => {
    const base = new Vec3(100, 40, 200);
    const w = world();
    const at = w.blockAt;
    const bot = { blockAt: (pos) => (pos.equals(new Vec3(100, 42, 200)) ? { name: 'light', boundingBox: 'empty', position: pos } : at(pos)) };
    assert.strictEqual(sorter.slotUsable(bot, LAYOUT, base), true);
    assert.strictEqual(sorter.slotProblem(bot, LAYOUT, base), null);
});

test('blinkAlongPoints：起點不在 1 格寬走道正中央，斜線會擦到兩旁箱子 → 先對齊這格正中央，再直衝走道深處', async () => {
    // 走道 z = 199（x = 101～120），兩旁 z = 198、z = 200 都是箱子；x ≤ 100 是空地（門口）
    const blocks = {};
    for (let x = 101; x <= 120; x++) { blocks[`${x},40,198`] = 'chest'; blocks[`${x},40,200`] = 'chest'; }
    const w = world(blocks);
    const bot = new EventEmitter();
    bot.blockAt = w.blockAt;
    let position = new Vec3(100.5, 40, 199.2); // 偏北 0.3
    bot.entity = {
        onGround: true,
        velocity: new Vec3(0, 0, 0),
        get position() { return position; },
        set position(value) { position = value; setImmediate(() => bot.emit('physicsTick')); }
    };
    const ticker = setInterval(() => bot.emit('physicsTick'), 1);
    blink.blinkState.rejected = false;
    try {
        const points = [];
        for (let x = 101; x <= 120; x++) points.push(new Vec3(x + 0.5, 40, 199.5));
        // 直線斜著過去會擦到箱子
        assert.match(blink.blinkProblem(bot, position.clone(), points[points.length - 1]), /擋著/);
        const jump = await blink.blinkAlongPoints(bot, points);
        assert.strictEqual(jump.count, 2); // 先對齊這格正中央，再直衝到底
        assert.strictEqual(jump.index, points.length);
        assert.deepStrictEqual([position.x, position.z], [120.5, 199.5]);
    } finally {
        clearInterval(ticker);
    }
});

test('planChain：路線要轉彎（沿走道 → 鑽過兩個箱子中間的空隙 → 隔壁走道）就分幾段，每段都是直線', () => {
    // 走道 A：z = 199（x = 100～110）；箱子排：z = 198，只有 x = 106 是空隙；走道 B：z = 197
    const blocks = {};
    for (let x = 95; x <= 115; x++) {
        if (x !== 106) blocks[`${x},40,198`] = 'chest';
        blocks[`${x},40,200`] = 'chest';
        blocks[`${x},40,196`] = 'chest';
    }
    const w = world(blocks);
    const points = [];
    for (let x = 101; x <= 106; x++) points.push(new Vec3(x + 0.5, 40, 199.5));
    points.push(new Vec3(106.5, 40, 198.5));
    for (let x = 106; x >= 102; x--) points.push(new Vec3(x + 0.5, 40, 197.5));
    const chain = blink.planChain(w, new Vec3(100.5, 40, 199.5), points, 0);
    // 走道 A 直衝到空隙前 → 穿過空隙到走道 B → 走道 B 直衝到底
    assert.deepStrictEqual(chain.map((h) => [h.to.x, h.to.z]), [[106.5, 199.5], [106.5, 197.5], [102.5, 197.5]]);
    // 每段都真的是直線過得去
    let cur = new Vec3(100.5, 40, 199.5);
    for (const hop of chain) {
        assert.strictEqual(blink.blinkProblem(w, cur, hop.to), null);
        cur = hop.to;
    }
});

test('planChain：路線斜著一步鑽進箱子中間的空隙（斜線會擦到箱子角）→ 拆成 L 形，先對齊空隙再直直進去', () => {
    // 走道 z = 199；z = 200 是一排箱子，只有 x = 106 是空隙；z = 201 是另一邊的走道；z = 198、202 是箱子
    const blocks = {};
    for (let x = 95; x <= 115; x++) {
        if (x !== 106) blocks[`${x},40,200`] = 'chest';
        blocks[`${x},40,198`] = 'chest';
        blocks[`${x},40,202`] = 'chest';
    }
    const w = world(blocks);
    const points = [];
    for (let x = 101; x <= 105; x++) points.push(new Vec3(x + 0.5, 40, 199.5));
    points.push(new Vec3(106.5, 40, 200.5)); // pathfinder 斜著走一步進空隙
    for (let x = 106; x >= 102; x--) points.push(new Vec3(x + 0.5, 40, 201.5));
    const start = new Vec3(100.5, 40, 199.5);
    const chain = blink.planChain(w, start, points, 0);
    assert.ok(chain.length > 0);
    assert.deepStrictEqual([chain[chain.length - 1].to.x, chain[chain.length - 1].to.z], [102.5, 201.5]); // 接到終點
    let cur = start;
    for (const hop of chain) {
        assert.strictEqual(blink.blinkProblem(w, cur, hop.to), null);
        cur = hop.to;
    }
});

test('airRoute／airBlink：地面過不去就從上面越過去——找三段都沒擋的最低高度；天花板太低要說', async () => {
    // 起點 (100.5, 40, 199.5)，目標 (106.5, 40, 199.5)，中間 x = 103 有一道 2 格高的牆
    const wall = { '103,40,199': 'stone', '103,41,199': 'stone' };
    const route = blink.airRoute(world(wall), new Vec3(100.5, 40, 199.5), new Vec3(106.5, 40, 199.5));
    assert.strictEqual(route.lift, 2); // 牆 2 格高：身體要抬到 42 才過得去
    assert.deepStrictEqual(route.points.map((p) => [p.x, p.y, p.z]), [[100.5, 42, 199.5], [106.5, 42, 199.5], [106.5, 40, 199.5]]);
    // 天花板：起點頭上 y = 42 有方塊
    assert.match(blink.airRoute(world({ ...wall, '100,42,199': 'stone' }), new Vec3(100.5, 40, 199.5), new Vec3(106.5, 40, 199.5)).reason, /天花板/);

    // 真的移動一次
    const w = world(wall);
    const bot = new EventEmitter();
    bot.blockAt = w.blockAt;
    let position = new Vec3(100.5, 40, 199.5);
    bot.entity = {
        onGround: true,
        velocity: new Vec3(0, 0, 0),
        get position() { return position; },
        set position(value) { position = value; setImmediate(() => bot.emit('physicsTick')); }
    };
    const ticker = setInterval(() => bot.emit('physicsTick'), 1);
    try {
        const result = await blink.airBlink(bot, new Vec3(106.5, 40, 199.5));
        assert.deepStrictEqual(result, { ok: true, lift: 2 });
        assert.deepStrictEqual([position.x, position.y, position.z], [106.5, 40, 199.5]);
    } finally {
        clearInterval(ticker);
    }
});

test('cellCenter：pathfinder 整理過的路線點已經是 x.5，不能再加 0.5；整數格子也換成正中央', () => {
    assert.deepStrictEqual(blink.cellCenter({ x: -1988.5, y: 26, z: 4587.5 }), new Vec3(-1988.5, 26, 4587.5));
    assert.deepStrictEqual(blink.cellCenter({ x: -1989, y: 26, z: 4587 }), new Vec3(-1988.5, 26, 4587.5));
    assert.deepStrictEqual(blink.cellCenter({ x: 100.5, y: 40, z: 199.5 }), new Vec3(100.5, 40, 199.5));
});

test('isProtectedItem：鑽石／獄髓工具留著；任務借來還沒還的也留著（兩邊存倉都不存、不丟），還了就照常', () => {
    const items = require('../core/items');
    for (const name of ['diamond_sword', 'diamond_axe', 'diamond_hoe', 'netherite_sword', 'netherite_axe', 'iron_pickaxe', 'stone_shovel']) {
        assert.ok(items.isProtectedItem(name), name);
    }
    assert.ok(!items.isProtectedItem('iron_sword'));
    assert.ok(sorter.isJunk({ name: 'iron_sword' }));
    assert.ok(!sorter.isSortable({ name: 'diamond_axe' }));

    items.trackBorrowed([{ names: ['iron_sword', 'bone_meal'] }]);
    try {
        assert.ok(items.isProtectedItem('iron_sword'));
        assert.ok(!sorter.isJunk({ name: 'iron_sword' }));     // 借來的鐵劍不能丟垃圾桶
        assert.ok(!sorter.isSortable({ name: 'bone_meal' }));  // 借來的骨粉不能分類走
    } finally {
        items.trackBorrowed([]);
    }
    assert.ok(sorter.isJunk({ name: 'iron_sword' }));
    assert.ok(sorter.isSortable({ name: 'bone_meal' }));
});

test('rebuildFromSigns：照箱子正面的告示牌重建倉儲清單（英文 ID、中文名用告示牌上的、層數）；看不懂的格子記成擋住', () => {
    // 第 0 格（100,40,200）疊 2 層、告示牌「鵝卵石 cobblestone 自動分類」；第 1 格（102,40,200）有箱子但告示牌空白；第 2 格空地
    const blocks = { '100,40,200': 'chest', '100,41,200': 'chest', '102,40,200': 'chest' };
    const signs = { '100,40,199': '鵝卵石 cobblestone 自動分類', '102,40,199': '' };
    const w = world(blocks);
    const bot = {
        registry: { itemsByName: { cobblestone: {} } },
        blockAt(pos) {
            const key = `${pos.x},${pos.y},${pos.z}`;
            if (key in signs) return { name: 'oak_wall_sign', boundingBox: 'empty', signText: signs[key], position: pos };
            const b = w.blockAt(pos);
            return b.name === 'chest' ? { ...b, getProperties: () => ({ type: 'single' }) } : b;
        }
    };
    const data = { items: {}, blocked: [] };
    const result = sorter.rebuildFromSigns(bot, { ...LAYOUT, MAX_LAYERS: 3 }, data);
    assert.strictEqual(result.count, 1);
    assert.deepStrictEqual(data.items.cobblestone, { slot: 0, pos: [100, 40, 200], layers: 2, partial: false, double: false, zh: '鵝卵石' });
    assert.deepStrictEqual(data.blocked, [1]);
    assert.strictEqual(result.unknown.length, 1);
});

test('appendDailyLog：分類錯誤日誌每天一檔、一行一筆加時間', () => {
    const { appendDailyLog } = require('../core/logFile');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sortlog-'));
    const date = new Date(2026, 11, 25, 18, 30, 5);
    const file = appendDailyLog('分類錯誤', ['❌ 箱子滿了', '📦 放進佇列區：鵝卵石×64'], { dir, date });
    appendDailyLog('分類錯誤', ['❌ 第二次'], { dir, date });
    assert.strictEqual(path.basename(file), '2026-12-25.txt');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 3);
    assert.match(lines[0], /^\[18:30:05\.000\] ❌ 箱子滿了$/);
});

test('downloadLangFile：照啟動器的方式找到 zh_tw.json 下載到 cache；已經有就不再下載', async () => {
    const { downloadLangFile, cachedLangFile } = require('../core/langCache');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lang-')), 'zh_tw.json');
    const calls = [];
    const fetchJson = async (url) => {
        calls.push(url);
        if (url.includes('version_manifest')) return { latest: { release: '1.21.11' }, versions: [{ id: '1.20.4', url: 'v1204' }, { id: '1.21.11', url: 'v12111' }] };
        if (url === 'v1204') return { assetIndex: { url: 'idx' } };
        if (url === 'idx') return { objects: { 'minecraft/lang/zh_tw.json': { hash: 'ab1234' } } };
        if (url.endsWith('/ab/ab1234')) return { 'item.minecraft.redstone': '紅石粉' };
        throw new Error(`沒想到的網址 ${url}`);
    };
    assert.strictEqual(cachedLangFile(file), null);
    assert.strictEqual(await downloadLangFile('1.20.4', { file, fetchJson }), file);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'item.minecraft.redstone': '紅石粉' });
    const count = calls.length;
    await downloadLangFile('1.20.4', { file, fetchJson });
    assert.strictEqual(calls.length, count); // 已經有了，不再下載
});

test('syncWithSigns：兩台電腦各自加了箱子——照告示牌對齊清單（新增、層數、告示牌改了、同物品兩個箱子）', () => {
    // 清單（這台電腦）：鵝卵石在第 0 格 1 層、泥土在第 1 格
    // 遊戲裡：第 0 格鵝卵石疊到 2 層；第 1 格告示牌改成沙子；第 2 格是另一台加的石頭；第 3 格又一個鵝卵石箱子
    const blocks = { '100,40,200': 'chest', '100,41,200': 'chest', '102,40,200': 'chest', '104,40,200': 'chest', '100,40,203': 'chest' };
    const signs = { '100,40,199': '鵝卵石 cobblestone 自動分類', '102,40,199': '沙 sand 自動分類', '104,40,199': '石頭 stone 自動分類', '100,40,202': '鵝卵石 cobblestone 自動分類' };
    const w = world(blocks);
    const bot = {
        registry: { itemsByName: { cobblestone: {}, sand: {}, stone: {}, dirt: {} } },
        blockAt(pos) {
            const key = `${pos.x},${pos.y},${pos.z}`;
            if (key in signs) return { name: 'oak_wall_sign', boundingBox: 'empty', signText: signs[key], position: pos };
            return w.blockAt(pos);
        }
    };
    const s = { ...LAYOUT, MAX_LAYERS: 3 }; // PER_ROW 3：第 3 格在下一排 (100, 40, 203)
    const data = { items: { cobblestone: { slot: 0, pos: [100, 40, 200], layers: 1, zh: '鵝卵石' }, dirt: { slot: 1, pos: [102, 40, 200], layers: 1, zh: '泥土' } }, blocked: [] };
    const result = sorter.syncWithSigns(bot, s, data);
    assert.strictEqual(data.items.cobblestone.layers, 2);
    assert.strictEqual(data.items.cobblestone.slot, 0);
    assert.strictEqual(data.items.dirt, undefined);
    assert.strictEqual(data.items.sand.slot, 1);
    assert.strictEqual(data.items.stone.slot, 2);
    assert.deepStrictEqual(data.blocked, [3]);
    assert.strictEqual(result.duplicates.length, 1);
    assert.match(result.duplicates[0], /鵝卵石 有兩個箱子：第 0 格和第 3 格/);
});

test('drainStash：存完再看暫存區，還有東西就一批一批拿出來分類（背包留 4 格），BOT 自己的牛排不拿；空的話這趟不再開', async () => {
    const stashItems = [...Array.from({ length: 10 }, (_, i) => ({ name: i < 6 ? 'cobblestone' : 'dirt', count: 64, type: i < 6 ? 1 : 2 })), { name: 'cooked_beef', count: 20, type: 3 }];
    const bag = [];
    const BAG_SIZE = 11; // 背包空格 11：一次拿 7 疊，留 4 格
    const bot = { inventory: { items: () => bag, emptySlotCount: () => BAG_SIZE - bag.length }, blockAt: (pos) => ({ name: 'chest', position: pos }) };
    const sorted = [];
    let opened = 0;
    const saved = { ...sorter.deps };
    Object.assign(sorter.deps, {
        chestTransaction: async (b, block, { work }) => {
            opened += 1;
            const chest = {
                inventoryStart: 27,
                inventoryEnd: 27 + BAG_SIZE,
                get slots() { return [...Array.from({ length: 27 }, (_, i) => stashItems[i] || null), ...Array.from({ length: BAG_SIZE }, (_, i) => bag[i] || null)]; }
            };
            await work(chest);
            return { ok: true };
        },
        shiftClick: async (b, slot) => { bag.push(stashItems.splice(slot, 1, null)[0]); },
        syncInventory: async () => {},
        sortNames: async (ctx, names) => { sorted.push(names); bag.splice(0, bag.length); return null; }
    });
    // shiftClick 拿走後留 null，下一批重新整理
    const realTransaction = sorter.deps.chestTransaction;
    sorter.deps.chestTransaction = async (...args) => { for (let i = stashItems.length - 1; i >= 0; i--) if (!stashItems[i]) stashItems.splice(i, 1); return realTransaction(...args); };
    const ctx = { bot, s: { SUPPLY: { stash: '暫存區' } }, places: { stash: new Vec3(1, 2, 3) }, isActive: () => true };
    try {
        assert.strictEqual(await sorter.drainStash(ctx), null);
        assert.strictEqual(sorted.length, 2);
        assert.deepStrictEqual(sorted[0], ['cobblestone', 'dirt']);
        assert.deepStrictEqual(sorted[1], ['dirt']);
        assert.deepStrictEqual(stashItems.filter(Boolean).map((it) => it.name), ['cooked_beef']);
        assert.strictEqual(ctx.stashEmpty, true);
        const before = opened;
        assert.strictEqual(await sorter.drainStash(ctx), null);
        assert.strictEqual(opened, before); // 這趟已經清空過，不再開
        assert.strictEqual(await sorter.drainStash({ ...ctx, stashEmpty: false, places: {} }), null); // 沒有暫存區（只有原木箱）不清
    } finally {
        Object.assign(sorter.deps, saved);
    }
});

test('pickUp：敲掉的界伏盒沒自己撿到 → 只追界伏盒掉落物（旁邊的泥土不理），走過去撿回來', async () => {
    const saved = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { pickupWaitMs: 30, pickupTotalMs: 2000, walkTimeoutMs: 500 });
    const spot = new Vec3(100, 40, 200);
    const inventory = [{ name: 'cobblestone', count: 64 }];
    const entities = {
        1: { id: 1, name: 'item', position: new Vec3(101.5, 40, 200.5), getDroppedItem: () => ({ name: 'dirt' }) },
        2: { id: 2, name: 'item', position: new Vec3(104.5, 40, 200.5), getDroppedItem: () => ({ name: 'shulker_box' }) }
    };
    const walked = [];
    const bot = {
        entity: { position: new Vec3(100.5, 40, 201.5) },
        entities,
        inventory: { items: () => inventory, emptySlotCount: () => 30 },
        clearControlStates() {},
        setControlState() {},
        pathfinder: {
            movements: null,
            setGoal() {},
            stop() {},
            async goto(goal) {
                walked.push([goal.x, goal.y, goal.z].join(','));
                bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
                for (const [id, e] of Object.entries(entities)) {
                    if (e.position.distanceTo(bot.entity.position) < 1.5) {
                        inventory.push({ name: e.getDroppedItem().name, count: 1 });
                        delete entities[id];
                    }
                }
            }
        }
    };
    const ctx = { bot, isActive: () => true, s: { ...LAYOUT }, places: {}, map: { items: {} } };
    try {
        assert.strictEqual(await sorter.pickUp(ctx, 1, spot), true);
        assert.deepStrictEqual(walked, ['104,40,200']); // 直接去界伏盒那裡，沒去撿泥土
        assert.ok(entities[1]); // 泥土還在地上
    } finally {
        Object.assign(sorter.SORT_TIMING, saved);
    }
});

test('廢土堆疊：原版不能疊的（空界伏盒、馬鞍）2 疊以上才試，拿數量最少的那疊；工具、裝東西的界伏盒、內容不同的藥水不算同一種', async () => {
    const registry = { itemsByName: {
        saddle: { stackSize: 1 }, shulker_box: { stackSize: 1 }, potion: { stackSize: 1 },
        totem_of_undying: { stackSize: 1 }, diamond_sword: { stackSize: 1, maxDurability: 1561 }, dirt: { stackSize: 64 }
    } };
    const bag = [
        { name: 'saddle', count: 5 }, { name: 'saddle', count: 2 }, { name: 'saddle', count: 1 },
        shulkerItem([]), shulkerItem([]), shulkerItem([['dirt', 64]]),
        { name: 'potion', count: 1, nbt: { a: 1 } }, { name: 'potion', count: 1, nbt: { a: 2 } },
        { name: 'totem_of_undying', count: 1 }, { name: 'totem_of_undying', count: 1 },
        { name: 'diamond_sword', count: 1 }, { name: 'diamond_sword', count: 1 },
        { name: 'dirt', count: 64 }, { name: 'dirt', count: 64 }
    ];
    const bot = { registry, inventory: { items: () => bag } };
    const names = sorter.stackCandidates(bot, ['totem_of_undying']).map((g) => `${g.name}×${g.stacks.length}`);
    assert.deepStrictEqual(names, ['saddle×3', 'shulker_box×2']); // 圖騰標過不能疊、劍有耐久、藥水內容不同、泥土本來就能疊

    // 馬鞍：拿數量最少（1 個）那疊點地板 → 全部合併；空界伏盒點了沒反應 → 試 2 次後記成不能疊
    const clicked = [];
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stack-')), 'map.json');
    const ctx = { bot, isActive: () => true, file, map: { items: {}, blocked: [], noStack: ['totem_of_undying'] } };
    const logs = [];
    const log = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    const saved = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { stackWaitMs: 10 });
    try {
        await sorter.stackUnstackables(ctx, {
            syncInventory: async () => {},
            sneakClickFloor: async (b, item) => {
                clicked.push(`${item.name}:${item.count}`);
                if (item.name === 'saddle') {
                    const total = bag.filter((it) => it.name === 'saddle').reduce((n, it) => n + it.count, 0);
                    for (let i = bag.length - 1; i >= 0; i--) if (bag[i].name === 'saddle') bag.splice(i, 1);
                    bag.push({ name: 'saddle', count: total });
                }
                return true;
            }
        });
    } finally {
        console.log = log;
        Object.assign(sorter.SORT_TIMING, saved);
    }
    assert.deepStrictEqual(clicked, ['saddle:1', 'shulker_box:1', 'shulker_box:1']);
    assert.deepStrictEqual(bag.filter((it) => it.name === 'saddle').map((it) => it.count), [8]);
    assert.deepStrictEqual(ctx.map.noStack, ['totem_of_undying', 'shulker_box']);
    assert.ok(logs.some((t) => /廢土堆疊：.* 3 疊 → 1 疊/.test(t)));
    assert.deepStrictEqual(sortMap.loadMap(file).noStack, ['totem_of_undying', 'shulker_box']); // 存進清單，下次不試
});

test('placeSign：伺服器拒絕放告示牌（剛瞬移過來）就等一下再貼一次；貼上了把之前「沒貼上」那筆拿掉', async () => {
    const base = new Vec3(100, 40, 200); // 正面朝北 → 告示牌在 (100, 40, 199)
    const world = new Map();
    const bot = {
        inventory: { items: () => [{ name: 'cherry_sign', count: 3 }] },
        blockAt: (pos) => ({ name: world.get(pos.toString()) || 'air', position: pos }),
        updateSign: (block, text) => { bot.written = text; }
    };
    let tries = 0;
    const saved = { ...sorter.deps };
    const savedTiming = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { signRetryWaitMs: 1, signEditWaitMs: 1 });
    Object.assign(sorter.deps, {
        syncInventory: async () => {},
        placeItem: async () => {
            tries += 1;
            if (tries === 1) throw new Error('Server refused to place cherry_sign: the block is still air');
            world.set(new Vec3(100, 40, 199).toString(), 'cherry_wall_sign');
        }
    });
    const ctx = { bot, s: LAYOUT, isActive: () => true, notes: ['平滑玄武岩 的箱子 (100, 40, 200) 沒貼上告示牌', '別的狀況'] };
    const log = console.log;
    console.log = () => {};
    try {
        assert.strictEqual(await sorter.placeSign(ctx, base, 'smooth_basalt'), true);
    } finally {
        console.log = log;
        Object.assign(sorter.deps, saved);
        Object.assign(sorter.SORT_TIMING, savedTiming);
    }
    assert.strictEqual(tries, 2);
    assert.match(bot.written, /smooth_basalt/);
    assert.deepStrictEqual(ctx.notes, ['別的狀況']);
});

test('isSortable：伺服器換過的新版物品（張開的擬目花顯示成火把花）照 ID 分類，跟火把花同一箱', () => {
    assert.strictEqual(sorter.isSortable({ name: 'torchflower', count: 22, customName: '{"text":"1.21.4 Open Eyeblossom"}' }), true);
});

test('placeSign：箱子記成混裝 → 舊告示牌敲掉重貼，多寫一行「（混裝）」', async () => {
    const base = new Vec3(100, 40, 200);
    const front = new Vec3(100, 40, 199).toString();
    const world = new Map([[front, { name: 'cherry_wall_sign', signText: '火把花 torchflower 自動分類' }]]);
    const bot = {
        inventory: { items: () => [{ name: 'cherry_sign', count: 3 }] },
        blockAt: (pos) => {
            const b = world.get(pos.toString());
            return b ? { ...b, entity: {}, position: pos } : { name: 'air', position: pos };
        },
        updateSign: (block, text) => { world.set(front, { name: 'cherry_wall_sign', signText: text.replace(/\n/g, ' ') }); }
    };
    const calls = [];
    const saved = { ...sorter.deps };
    const savedTiming = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { signRetryWaitMs: 1, signEditWaitMs: 1, signVerifyMs: 50 });
    Object.assign(sorter.deps, {
        syncInventory: async () => {},
        digBlock: async () => { calls.push('dig'); world.delete(front); },
        placeItem: async () => { calls.push('place'); world.set(front, { name: 'cherry_wall_sign', signText: '' }); }
    });
    const ctx = { bot, s: LAYOUT, isActive: () => true, notes: [], map: { items: { torchflower: { pos: [100, 40, 200], mixed: true } } } };
    const log = console.log;
    console.log = () => {};
    try {
        assert.strictEqual(await sorter.placeSign(ctx, base, 'torchflower', { replace: true }), true);
    } finally {
        console.log = log;
        Object.assign(sorter.deps, saved);
        Object.assign(sorter.SORT_TIMING, savedTiming);
    }
    assert.deepStrictEqual(calls, ['dig', 'place']);
    assert.match(world.get(front).signText, /torchflower.*（混裝）/);
});

// ── 從倉庫拿東西（takeItemHere）：散裝先拿，不夠開只裝這種物品的界伏盒 ──
function storageWorld({ chestItems, bagItems = [], bagSize = 10, openFails = false }) {
    const chest = Array.from({ length: 27 }, (_, i) => chestItems[i] || null);
    const bag = Array.from({ length: bagSize }, (_, i) => bagItems[i] || null);
    let current = chest;
    const calls = { placed: 0, broken: 0, deposited: 0 };
    let placed = null;
    const contentsOf = (box) => {
        const slots = Array(27).fill(null);
        (shulker.shulkerContents(box) || []).forEach((it, i) => { slots[i] = { name: it.name, count: it.count }; });
        return slots;
    };
    const toBag = (item) => { const i = bag.indexOf(null); if (i >= 0) bag[i] = item; };
    const bot = {
        entity: { position: new Vec3(100.5, 40, 203.5) },
        registry: { itemsByName: { string: { stackSize: 64 } } },
        inventory: { items: () => bag.filter(Boolean), emptySlotCount: () => bag.filter((it) => !it).length },
        blockAt: (pos) => (pos.y < 40 ? { name: 'stone', boundingBox: 'block', position: pos } : { name: 'air', boundingBox: 'empty', position: pos }),
        openContainer: async () => {
            if (openFails) throw new Error('界伏盒打不開');
            current = placed.slots;
            return { inventoryStart: 27, inventoryEnd: 27 + bagSize, get slots() { return [...current, ...bag]; }, close: () => { current = chest; } };
        }
    };
    const deps = {
        chestTransaction: async (b, block, { work }) => {
            current = chest;
            await work({ inventoryStart: 27, inventoryEnd: 27 + bagSize, get slots() { return [...chest, ...bag]; } });
            return { ok: true };
        },
        shiftClick: async (b, slot) => { const it = current[slot]; current[slot] = null; toBag(it); },
        syncInventory: async () => {},
        walkTo: async () => true,
        placeShulker: async (ctx, box) => { calls.placed += 1; bag[bag.indexOf(box)] = null; placed = { box, slots: contentsOf(box) }; return null; },
        breakShulker: async () => {
            calls.broken += 1;
            const left = placed.slots.filter(Boolean).map((it) => [it.name, it.count]);
            toBag(shulkerItem(left, placed.box.name));
            return null;
        },
        depositShulker: async () => {
            calls.deposited += 1;
            const i = bag.findIndex((it) => it && shulker.holdsOnly(it, 'string'));
            chest[chest.indexOf(null)] = bag[i];
            bag[i] = null;
            return true;
        }
    };
    const entry = { pos: [100, 40, 200], layers: 1 };
    const file = path.join(os.tmpdir(), `sort-take-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
    const alerts = [];
    const ctx = { bot, s: { ...LAYOUT }, map: { items: { string: entry } }, file, isActive: () => true, alert: (t) => alerts.push(t) };
    const count = () => bot.inventory.items().filter((it) => it.name === 'string').reduce((sum, it) => sum + it.count, 0);
    return { bot, ctx, deps, chest, bag, calls, entry, count, alerts, file };
}

async function withStorageDeps(world, fn) {
    const saved = { ...sorter.deps };
    const timing = { ...sorter.SORT_TIMING };
    Object.assign(sorter.deps, world.deps);
    Object.assign(sorter.SORT_TIMING, { afterOpenMs: 0, clickPauseMs: 0 });
    try {
        return await fn();
    } finally {
        Object.assign(sorter.deps, saved);
        Object.assign(sorter.SORT_TIMING, timing);
        fs.rmSync(world.file, { force: true });
    }
}

test('takeItemHere：散裝先拿，不夠開只裝線的界伏盒拿到夠，剩下的界伏盒放回同一層；混裝的界伏盒不碰', async () => {
    const world = storageWorld({
        chestItems: [
            { name: 'string', count: 10 },
            shulkerItem([['string', 64], ['cobblestone', 64]]),  // 混裝：不碰
            shulkerItem([['string', 64], ['string', 64], ['string', 64]])
        ]
    });
    const want = 100;
    await withStorageDeps(world, async () => {
        const reason = await sorter.takeItemHere(world.ctx, 'string', () => want - world.count(), 3);
        assert.strictEqual(reason, null);
    });
    assert.ok(world.count() >= want, `拿到 ${world.count()} 個`);
    assert.strictEqual(world.count(), 10 + 128);  // 一疊一疊拿，拿到夠就停
    assert.strictEqual(world.calls.placed, 1);
    assert.strictEqual(world.calls.deposited, 1);   // 還剩一疊的界伏盒放回去
    assert.strictEqual(world.entry.partial, true);
    const back = world.chest.filter((it) => it && shulker.holdsOnly(it, 'string'));
    assert.deepStrictEqual(shulker.shulkerContents(back[0]), [{ name: 'string', count: 64 }]);
    assert.ok(world.chest.some((it) => it && shulker.isShulker(it.name) && !shulker.holdsOnly(it, 'string')));  // 混裝還在
});

test('takeItemHere：背包空格剛好只夠拿出界伏盒、打開後卻拿不了東西 → 一開始就不拿出來（以前一層空轉 27 次）', async () => {
    const filler = Array.from({ length: 6 }, () => ({ name: 'dirt', count: 64 }));
    const world = storageWorld({
        chestItems: [shulkerItem([['string', 64]]), shulkerItem([['string', 64]])],
        bagItems: filler, bagSize: 10  // 空 4 格 = keepFree 3 + 1
    });
    await withStorageDeps(world, () => sorter.takeItemHere(world.ctx, 'string', () => 64 - world.count(), 3));
    assert.strictEqual(world.calls.placed, 0);
    assert.strictEqual(world.count(), 0);
});

test('takeItemHere：界伏盒打不開、什麼都沒拿到 → 敲回來放回去，不再一盒一盒開下去', async () => {
    const world = storageWorld({
        chestItems: [shulkerItem([['string', 64]]), shulkerItem([['string', 64]]), shulkerItem([['string', 64]])],
        openFails: true
    });
    await withStorageDeps(world, () => sorter.takeItemHere(world.ctx, 'string', () => 64 - world.count(), 3));
    assert.strictEqual(world.calls.placed, 1);
    assert.strictEqual(world.calls.broken, 1);
    assert.strictEqual(world.calls.deposited, 1);
    assert.strictEqual(world.chest.filter((it) => it && shulker.holdsOnly(it, 'string')).length, 3);
});

test('sortcheck identifyContents：告示牌沒字的箱子裝什麼——只有一種、空的、混著好幾種（界伏盒裡的也算）', () => {
    const { identifyContents } = require('./sortItems');
    assert.deepStrictEqual(identifyContents([null, { name: 'cracked_polished_blackstone_bricks', count: 64 }, { name: 'cracked_polished_blackstone_bricks', count: 3 }]), { name: 'cracked_polished_blackstone_bricks' });
    assert.deepStrictEqual(identifyContents([null, null]), { empty: true });
    assert.deepStrictEqual(identifyContents([{ name: 'dirt' }, { name: 'stone' }]), { mixed: ['dirt', 'stone'] });
});
