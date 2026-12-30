const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { surveyOffset, describeOffset } = require('./survey');

/** 藍圖：一排漏斗、箱子、中繼器（加一堆石頭當地板）。 */
function blueprint() {
    const blocks = new Map();
    const add = (x, y, z, name) => blocks.set(`${x},${y},${z}`, { pos: new Vec3(x, y, z), name });
    for (let x = 0; x < 10; x++) {
        add(x, 0, 0, 'stone');
        add(x, 1, 0, x % 2 ? 'hopper' : 'repeater');
        add(x, 2, 0, 'chest');
    }
    return { blocks };
}

/** 現場：藍圖整個平移 (dx,dy,dz) 蓋好，其他地方是地形石頭。 */
function world(bp, shift, extra = {}) {
    const at = new Map(Object.entries(extra));
    for (const t of bp.blocks.values()) at.set(`${t.pos.x + shift[0]},${t.pos.y + shift[1]},${t.pos.z + shift[2]}`, t.name);
    return { blockAt: (p) => ({ name: at.get(`${p.x},${p.y},${p.z}`) || (p.y < 0 ? 'stone' : 'air') }) };
}

test('surveyOffset：現場整個高 3 格 → 回報 dy=3；位置對的、空地都不報', () => {
    const bp = blueprint();
    const up = surveyOffset(world(bp, [0, 3, 0]), bp);
    assert.deepStrictEqual({ dx: up.dx, dy: up.dy, dz: up.dz }, { dx: 0, dy: 3, dz: 0 });
    assert.strictEqual(up.base, 0);
    assert.strictEqual(describeOffset(up), '高 3 格');
    assert.strictEqual(describeOffset({ dx: -1, dy: -2, dz: 2 }), '低 2 格、偏西 1 格、偏南 2 格');

    assert.strictEqual(surveyOffset(world(bp, [0, 0, 0]), bp), null);                     // 對齊
    assert.strictEqual(surveyOffset({ blockAt: () => ({ name: 'air' }) }, bp), null);       // 空地
    assert.strictEqual(surveyOffset({ blockAt: () => ({ name: 'stone' }) }, bp), null);     // 整片石頭（地形）不算
});
