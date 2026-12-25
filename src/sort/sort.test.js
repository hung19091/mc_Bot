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
    assert.ok(blink.blinkState.rejected);
    assert.strictEqual(await blink.tryBlink(bad, new Vec3(110, 40, 199), true), false); // 被拉回過就不再試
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
