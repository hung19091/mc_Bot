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

const LAYOUT = { ...sorter.SORT_DEFAULTS, ORIGIN: [100, 40, 200], FACING: 'north', ROW_DIR: 'east', NEXT_ROW_DIR: 'south', SPACING: 2, ROW_SPACING: 3, PER_ROW: 3, ROWS: 2 };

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
    assert.ok(sorter.isSortable({ name: 'diamond_sword' }));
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
            setImmediate(() => {
                if (rejectAt !== null && moves === rejectAt) {
                    position = start.clone();
                    bot.emit('forcedMove');
                }
                bot.emit('physicsTick');
            });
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
    assert.ok(blink.blinkState.rejected && !blink.blinkState.disabled); // 被拉回一次：暫停，還沒關掉
    assert.strictEqual(await blink.tryBlink(bad, new Vec3(110, 40, 199), true), false); // 暫停中不試
    bad.stop();
    blink.blinkState.rejected = false;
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

test('markRejected：被拉回一次只暫停（可能是 LAG），時間到又能瞬移；短時間被拉回 3 次才關掉', () => {
    blink.blinkState.rejected = false;
    blink.markRejected('測試', '拉回');
    assert.ok(blink.blinkState.rejected);
    blink.blinkState.pausedUntil = 0; // 暫停時間到
    assert.ok(!blink.blinkState.rejected);
    blink.markRejected('測試', '拉回');
    blink.blinkState.pausedUntil = 0;
    let told = '';
    blink.markRejected('測試', '拉回', (text) => { told = text; });
    assert.ok(blink.blinkState.disabled && blink.blinkState.rejected);
    assert.match(told, /3 次/);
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
    const s = { ...sorter.SORT_DEFAULTS, SPACING: 3, ROW_SPACING: 3, MAX_LAYERS: 3 };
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

test('fitCount：每個佔 2 格、每隔 spacing 一個', () => {
    assert.deepStrictEqual([0, 1, 2, 4, 5, 29].map((n) => corner.fitCount(n, 3)), [0, 0, 1, 1, 2, 10]);
});
