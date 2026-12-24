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
