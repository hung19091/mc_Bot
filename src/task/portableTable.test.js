const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { findOpenSpots } = require('./portableTable');

// 地板 y=63 全是石頭，BOT 站在 (0,64,0)；blocked 裡的格子是實心方塊
function fakeBot(blocked = new Set()) {
    return {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        blockAt: (p) => {
            const solid = p.y <= 63 || blocked.has(`${p.x},${p.y},${p.z}`);
            return { name: solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty' };
        }
    };
}

test('findOpenSpots：找附近 2～5 格的平地，近的排前面，不回傳腳下那格', () => {
    const spots = findOpenSpots(fakeBot());
    assert.ok(spots.length > 0);
    for (const s of spots) {
        assert.strictEqual(s.y, 64);
        assert.ok(Math.hypot(s.x, s.z) >= 2);
    }
    assert.strictEqual(Math.hypot(spots[0].x, spots[0].z), 2);
});

test('findOpenSpots：頭上有方塊（天花板）的位置不要', () => {
    const blocked = new Set();
    for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) if (x >= 0) blocked.add(`${x},67,${z}`);
    const spots = findOpenSpots(fakeBot(blocked), { limit: 100 });
    assert.ok(spots.length > 0);
    assert.ok(spots.every((s) => s.x < 0));
});
