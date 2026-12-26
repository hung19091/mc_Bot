const test = require('node:test');
const assert = require('node:assert');
const { TaskMovements, jumpBoostLevel } = require('./pathMoves');

const JUMP_BOOST_ID = 8;

/** 不經過建構子的 TaskMovements：只換掉 getBlock，世界是 solid 裡的實心方塊。 */
function movementsWith(solid, jumpLevel) {
    const movements = Object.create(TaskMovements.prototype);
    movements.bot = {
        registry: { effectsByName: { JumpBoost: { id: JUMP_BOOST_ID } } },
        entity: { effects: jumpLevel > 0 ? { [JUMP_BOOST_ID]: { amplifier: jumpLevel - 1 } } : {} }
    };
    const set = new Set(solid.map(([x, y, z]) => `${x},${y},${z}`));
    movements.getBlock = (node, dx, dy, dz) => {
        const y = node.y + dy;
        const physical = set.has(`${node.x + dx},${y},${node.z + dz}`) || y < 0;
        return { physical, safe: !physical, liquid: false, height: physical ? y + 1 : y };
    };
    return movements;
}

// 站在 (0,0,0)，東邊 (1,0,0)、(1,1,0) 是 2 格高的牆，跳上去會站在 (1,2,0)
const WALL = [[1, 0, 0], [1, 1, 0]];

test('jumpBoostLevel：讀身上的跳躍提升等級', () => {
    assert.strictEqual(jumpBoostLevel(movementsWith([], 0).bot), 0);
    assert.strictEqual(jumpBoostLevel(movementsWith([], 2).bot), 2);
});

test('跳躍提升 II：2 格高的牆可以直接跳上去', () => {
    const neighbors = [];
    movementsWith(WALL, 2).getMoveJumpUp2({ x: 0, y: 0, z: 0, remainingBlocks: 0 }, { x: 1, z: 0 }, neighbors);
    assert.deepStrictEqual(neighbors.map((m) => [m.x, m.y, m.z]), [[1, 2, 0]]);
});

test('頭上有東西擋住、或牆有 3 格高，就不跳', () => {
    const neighbors = [];
    movementsWith([...WALL, [0, 3, 0]], 2).getMoveJumpUp2({ x: 0, y: 0, z: 0, remainingBlocks: 0 }, { x: 1, z: 0 }, neighbors);
    movementsWith([...WALL, [1, 2, 0]], 2).getMoveJumpUp2({ x: 0, y: 0, z: 0, remainingBlocks: 0 }, { x: 1, z: 0 }, neighbors);
    assert.deepStrictEqual(neighbors, []);
});

test('1 格高的台階不用新的跳法（交給原本的跳 1 格）', () => {
    const neighbors = [];
    movementsWith([[1, 0, 0]], 2).getMoveJumpUp2({ x: 0, y: 0, z: 0, remainingBlocks: 0 }, { x: 1, z: 0 }, neighbors);
    assert.deepStrictEqual(neighbors, []);
});

test('allowJumpUp2 = false：就算有跳躍提升 II 也不規劃跳 2 格（照那種路線走卡住時改用一般走法重算）', () => {
    const { Movements } = require('mineflayer-pathfinder');
    const saved = Movements.prototype.getNeighbors;
    Movements.prototype.getNeighbors = () => [];
    try {
        const on = movementsWith(WALL, 2);
        on.allowJumpUp2 = true;
        assert.strictEqual(on.getNeighbors({ x: 0, y: 0, z: 0, remainingBlocks: 0 }).length, 1);
        const off = movementsWith(WALL, 2);
        off.allowJumpUp2 = false;
        assert.strictEqual(off.getNeighbors({ x: 0, y: 0, z: 0, remainingBlocks: 0 }).length, 0);
    } finally {
        Movements.prototype.getNeighbors = saved;
    }
});
