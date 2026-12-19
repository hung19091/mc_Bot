const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { installFlightTracker, canFly, planFlight, stepToward, FLIGHT_CONFIG } = require('./flight');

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

test('stepToward：水平、垂直分開限速，快到了就直接到位', () => {
    const step = stepToward(new Vec3(0, 0, 0), new Vec3(30, 10, 40));
    assert.ok(Math.abs(Math.hypot(step.x, step.z) - FLIGHT_CONFIG.speed) < 1e-9);
    assert.strictEqual(step.y, FLIGHT_CONFIG.verticalSpeed);
    assert.deepStrictEqual(stepToward(new Vec3(0, 0, 0), new Vec3(0.3, -0.1, 0)).toArray(), [0.3, -0.1, 0]);
});

test('isSpaceClear：貼著牆時浮點誤差不會把牆那一格算進來', () => {
    const { isSpaceClear } = require('./flight');
    const wall = [];
    for (let y = 0; y < 3; y++) wall.push([-1, y, 0]);
    // 牆在 x = -1 那排，東面是 x = 0；BOT 貼牆時 x 約 0.3，算出來可能是 0.29999999
    assert.strictEqual(isSpaceClear(fakeWorld(wall), new Vec3(0.3 - 1e-9, 0, 0.5)), true);
    assert.strictEqual(isSpaceClear(fakeWorld(wall), new Vec3(0.2, 0, 0.5)), false);
});
