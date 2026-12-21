// 建築飛行路線：被困在屋簷下要先橫移出來、遇到牆從藍圖上方繞過去、完全被圍住回報找不到。
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { planAirRoute, simplify } = require('./airRoute');
const { isSpaceClear } = require('../task/flight');

/** 假世界：solid(x, y, z) 為 true 的是實心方塊，其他是空氣；y < 0 是地面。 */
function worldBot(solid) {
    return {
        blockAt(pos) {
            const filled = pos.y < 0 || solid(pos.x, pos.y, pos.z);
            return { name: filled ? 'stone' : 'air', boundingBox: filled ? 'block' : 'empty', position: pos };
        }
    };
}

/** 路線上每一段（直線）都要身體塞得下。 */
function assertRouteClear(bot, from, points) {
    let previous = from;
    for (const point of points) {
        const steps = Math.ceil(previous.distanceTo(point) / 0.1);
        for (let i = 0; i <= steps; i++) {
            const pos = previous.plus(point.minus(previous).scaled(i / Math.max(steps, 1)));
            assert.ok(isSpaceClear(bot, pos), `路線經過 ${pos} 會撞到方塊`);
        }
        previous = point;
    }
}

test('頭頂有屋簷、前面有牆：先橫移出屋簷，飛到藍圖最高點上方 2 格繞過牆，再降到目標', () => {
    const topY = 6;
    const bot = worldBot((x, y, z) =>
        (y === 2 && x >= -1 && x <= 1 && z >= -1 && z <= 1)   // 屋簷：BOT 頭頂
        || (x === 5 && y <= topY && z >= -12 && z <= 12));    // 牆：跟藍圖一樣高
    const from = new Vec3(0.5, 0, 0.5);
    const route = planAirRoute(bot, from, [{ feet: new Vec3(10.5, 0, 0.5) }], { topY });
    assert.ok(route, '應該找得到路線');
    assertRouteClear(bot, from, route.points);
    assert.ok(Math.max(...route.points.map((p) => p.y)) >= topY + 2, '要從藍圖上方 2 格繞過去');
    const first = route.points.find((p) => p.distanceTo(from) > 0.01);
    assert.strictEqual(first.y, 0, '第一段要先橫移（頭頂被擋住）');
    assert.deepStrictEqual(route.points[route.points.length - 1], new Vec3(10.5, 0, 0.5));
});

test('有好幾個可停的位置：選成本最低的（正上方沒有額外成本）', () => {
    const bot = worldBot(() => false);
    const from = new Vec3(0.5, 0, 0.5);
    const route = planAirRoute(bot, from, [
        { feet: new Vec3(3.5, 0, 0.5), penalty: 2 },
        { feet: new Vec3(4.5, 0, 0.5), penalty: 0 }
    ]);
    assert.deepStrictEqual(route.goal.feet, new Vec3(4.5, 0, 0.5)); // 多走 1 格但少 2 成本
});

test('完全被圍住：回報找不到', () => {
    const bot = worldBot((x, y, z) => !(x === 0 && z === 0 && (y === 0 || y === 1)));
    assert.strictEqual(planAirRoute(bot, new Vec3(0.5, 0, 0.5), [{ feet: new Vec3(5.5, 0, 0.5) }], { topY: 3 }), null);
});

test('路線簡化：直線上的中間點去掉，只留轉彎處', () => {
    const pts = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0], [2, 2, 0], [3, 2, 0]].map(([x, y, z]) => new Vec3(x, y, z));
    assert.deepStrictEqual(simplify(pts).map((p) => p.toString()), ['(0, 0, 0)', '(2, 0, 0)', '(2, 2, 0)', '(3, 2, 0)']);
});
