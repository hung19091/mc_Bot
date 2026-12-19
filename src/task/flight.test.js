const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { installFlightTracker, canFly, planFlight, flightTick } = require('./flight');

/** 假世界：solid 裡的座標是實心方塊，其他是空氣；超出 loaded 範圍的算沒載入。 */
function fakeWorld(solid) {
    const set = new Set(solid.map(([x, y, z]) => `${x},${y},${z}`));
    return {
        blockAt: (pos) => {
            if (Math.abs(pos.x) > 50 || Math.abs(pos.z) > 50) return null;
            const isSolid = set.has(`${pos.x},${pos.y},${pos.z}`) || pos.y < 0;
            return { name: isSolid ? 'stone' : 'air', boundingBox: isSolid ? 'block' : 'empty' };
        }
    };
}

test('伺服器的飛行權限：收到 abilities 封包才算能飛', () => {
    const bot = { _client: new EventEmitter() };
    installFlightTracker(bot);
    assert.strictEqual(canFly(bot), false);
    bot._client.emit('abilities', { flags: 0x04 });
    assert.strictEqual(canFly(bot), true);
    bot._client.emit('abilities', { flags: 0 });
    assert.strictEqual(canFly(bot), false);
});

test('planFlight：空曠時水平直飛過去', () => {
    const route = planFlight(fakeWorld([]), new Vec3(0.5, 0, 0.5), new Vec3(10.5, 0, 0.5));
    assert.deepStrictEqual(route.map((p) => p.toArray()), [[10.5, 0, 0.5]]);
});

test('planFlight：中間有 3 格高的牆，就先升高飛過去再降落', () => {
    const wall = [];
    for (let y = 0; y < 3; y++) for (let z = -3; z <= 3; z++) wall.push([5, y, z]);
    const route = planFlight(fakeWorld(wall), new Vec3(0.5, 0, 0.5), new Vec3(10.5, 0, 0.5));
    assert.deepStrictEqual(route.map((p) => p.toArray()), [[0.5, 3, 0.5], [10.5, 3, 0.5], [10.5, 0, 0.5]]);
});

test('planFlight：頭頂被擋住、或目的地沒載入，就不飛', () => {
    const roof = [[0, 2, 0], [5, 0, 0], [5, 1, 0]];
    assert.strictEqual(planFlight(fakeWorld(roof), new Vec3(0.5, 0, 0.5), new Vec3(10.5, 0, 0.5)), null);
    assert.strictEqual(planFlight(fakeWorld([]), new Vec3(0.5, 0, 0.5), new Vec3(80.5, 0, 0.5)), null);
});

/** 用 flightTick 一路飛到 target，回傳經過幾 tick、最快每 tick 幾格、最後停在哪。 */
function simulate(from, target) {
    let position = from;
    let velocity = new Vec3(0, 0, 0);
    let maxH = 0;
    let maxV = 0;
    let ticks = 0;
    let firstMove = null;
    while ((position.distanceTo(target) > 0.05 || velocity.norm() > 0.05) && ticks < 2000) {
        const step = flightTick(position, velocity, target);
        if (!firstMove) firstMove = step.move;
        maxH = Math.max(maxH, Math.hypot(step.move.x, step.move.z));
        maxV = Math.max(maxV, Math.abs(step.move.y));
        position = position.plus(step.move);
        velocity = step.velocity;
        ticks += 1;
    }
    return { ticks, maxH, maxV, position, firstMove };
}

test('flightTick：照原版物理慢慢加速，最快不超過原版衝刺飛行，滑行停在目標', () => {
    const flat = simulate(new Vec3(0, 0, 0), new Vec3(40, 0, 0));
    assert.ok(flat.firstMove.x < 0.1, '第一 tick 只能加速一點點，不能瞬間全速');
    assert.ok(flat.maxH <= 1.09 + 1e-9, `水平最快 ${flat.maxH}`);
    assert.ok(flat.position.distanceTo(new Vec3(40, 0, 0)) <= 0.05);
    assert.ok(flat.ticks < 20 * 8, `40 格飛了 ${flat.ticks} tick`);

    const up = simulate(new Vec3(0, 0, 0), new Vec3(0, 3, 0));
    assert.ok(up.maxV <= 0.375 + 1e-9, `垂直最快 ${up.maxV}`);
    assert.ok(up.position.distanceTo(new Vec3(0, 3, 0)) <= 0.05);
});

test('isSpaceClear：貼著牆時浮點誤差不會把牆那一格算進來', () => {
    const { isSpaceClear } = require('./flight');
    const wall = [];
    for (let y = 0; y < 3; y++) wall.push([-1, y, 0]);
    // 牆在 x = -1 那排，東面是 x = 0；BOT 貼牆時 x 約 0.3，算出來可能是 0.29999999
    assert.strictEqual(isSpaceClear(fakeWorld(wall), new Vec3(0.3 - 1e-9, 0, 0.5)), true);
    assert.strictEqual(isSpaceClear(fakeWorld(wall), new Vec3(0.2, 0, 0.5)), false);
});

test('planFlight：站位在水裡也能飛過去（最後垂直降落進水）', () => {
    const world = fakeWorld([]);
    const blockAt = world.blockAt;
    world.blockAt = (pos) => (pos.x === 5 && pos.y === 0 && pos.z === 0 ? { name: 'water', boundingBox: 'empty' } : blockAt(pos));
    const route = planFlight(world, new Vec3(0.5, 1, 0.5), new Vec3(5.5, 0, 0.5));
    assert.deepStrictEqual(route.map((p) => p.toArray()), [[5.5, 1, 0.5], [5.5, 0, 0.5]]);
});
