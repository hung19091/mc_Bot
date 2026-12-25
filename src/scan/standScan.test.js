const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const registry = require('minecraft-data')('1.20.4');
const { describeEntity, summarize, scanStands, SCAN_CONFIG } = require('./standScan');

/** 照 minecraft-data 的欄位名稱組出實體資料（index → 值）。 */
function meta(type, values) {
    const keys = registry.entitiesByName[type].metadataKeys;
    const result = {};
    for (const [key, value] of Object.entries(values)) result[keys.indexOf(key)] = value;
    return result;
}

const item = (name, count = 1) => ({ name, count });

function armorStand(id, pos, { head = 'emerald_block', flags = 0x01 | 0x08, invisible = true, headPose = { pitch: 30, yaw: -45, roll: 10 } } = {}) {
    const equipment = [];
    if (head) equipment[5] = item(head);
    return {
        id, name: 'armor_stand', position: pos, yaw: Math.PI / 2, pitch: 0, equipment,
        metadata: meta('armor_stand', { shared_flags: invisible ? 0x20 : 0, client_flags: flags, head_pose: headPose, no_gravity: true })
    };
}

test('describeEntity：盔甲座的位置、面向、隱形縮小沒底座、頭上戴的方塊、頭轉的角度都讀得出來', () => {
    const record = describeEntity(registry, armorStand(7, new Vec3(10.5, 64, -3.25)), new Vec3(10, 64, -4));
    assert.deepStrictEqual(record.pos, [10.5, 64, -3.25]);
    assert.deepStrictEqual(record.rel, [0.5, 0, 0.75]);
    assert.strictEqual(record.yaw, 90);
    assert.ok(record.invisible && record.small && record.noBaseplate && record.noGravity);
    assert.strictEqual(record.marker, undefined);
    assert.deepStrictEqual(record.equipment, { head: 'emerald_block' });
    assert.deepStrictEqual(record.pose.head, [30, -45, 10]);
});

test('describeEntity：方塊展示實體讀出方塊、位移、縮放；物品展示讀出物品；其他實體不算', () => {
    const stone = registry.blocksByName.stone.defaultState;
    const block = describeEntity(registry, {
        id: 1, name: 'block_display', position: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
        metadata: meta('block_display', { block_state: stone, translation: { x: 0.5, y: 0, z: -0.5 }, scale: { x: 2, y: 2, z: 2 } })
    }, new Vec3(0, 0, 0));
    assert.strictEqual(block.block, 'stone');
    assert.deepStrictEqual(block.translation, [0.5, 0, -0.5]);
    assert.deepStrictEqual(block.scale, [2, 2, 2]);

    const shown = describeEntity(registry, {
        id: 2, name: 'item_display', position: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
        metadata: meta('item_display', { item_stack: { present: true, itemId: registry.itemsByName.diamond.id, itemCount: 3 } })
    }, new Vec3(0, 0, 0));
    assert.strictEqual(shown.item, 'diamond×3');

    assert.strictEqual(describeEntity(registry, { id: 3, name: 'zombie', position: new Vec3(0, 0, 0), metadata: {} }, new Vec3(0, 0, 0)), null);
});

test('summarize：數量、隱形縮小有轉姿勢幾個、用到哪些方塊、整個作品多大', () => {
    const origin = new Vec3(0, 64, 0);
    const records = [
        armorStand(1, new Vec3(0, 64, 0)),
        armorStand(2, new Vec3(3, 66, 1)),
        armorStand(3, new Vec3(1, 65, 4), { head: 'red_concrete', invisible: false, flags: 0, headPose: { pitch: 0, yaw: 0, roll: 0 } })
    ].map((e) => describeEntity(registry, e, origin));
    const text = summarize(records, 32);
    assert.match(text, /找到 3 個（armor_stand 3）/);
    assert.match(text, /隱形 2、縮小 2、有轉姿勢 2/);
    assert.match(text, /綠寶石方塊×2/);
    assert.match(text, /範圍 x 3、y 2、z 4 格/);
    assert.match(summarize([], 16), /半徑 16 格內沒有/);
});

test('scanStands：只掃半徑內的，存成 JSON 回報檔名；沒有就不存檔', () => {
    const me = { position: new Vec3(0.5, 64, 0.5) };
    const bot = {
        version: '1.20.4', registry, entity: me,
        entities: { 0: me, 1: armorStand(1, new Vec3(2, 64, 2)), 2: armorStand(2, new Vec3(80, 64, 0)) }
    };
    const text = scanStands(bot, '10');
    const match = /存在 (scans[\\/]standscan-\S+\.json)/.exec(text);
    assert.ok(match, text);
    const file = path.resolve(__dirname, '../..', match[1]);
    try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.strictEqual(data.radius, 10);
        assert.strictEqual(data.entities.length, 1);
        assert.strictEqual(data.entities[0].id, 1);
    } finally {
        fs.rmSync(file, { force: true });
    }
    assert.match(scanStands({ ...bot, entities: { 0: me } }), new RegExp(`半徑 ${SCAN_CONFIG.defaultRadius} 格內沒有`));
});
