const test = require('node:test');
const assert = require('node:assert');
const { castOnce, FISHING_CONFIG } = require('./fishing');

function createBot(fish) {
    return {
        heldItem: { name: 'fishing_rod' },
        entities: { 7: { name: 'fishing_bobber' } },
        reeled: 0,
        activateItem() { this.reeled += 1; },
        fish
    };
}

test('castOnce：魚上鉤回傳 true', async () => {
    const bot = createBot(() => Promise.resolve());
    assert.strictEqual(await castOnce(bot, () => true), true);
    assert.strictEqual(bot.reeled, 0);
});

test('castOnce：太久沒動靜就收竿，回傳 false', async () => {
    const original = FISHING_CONFIG.castTimeoutMs;
    FISHING_CONFIG.castTimeoutMs = 20;
    try {
        let cancel;
        const bot = createBot(() => new Promise((resolve, reject) => { cancel = reject; }));
        assert.strictEqual(await castOnce(bot, () => true), false);
        assert.strictEqual(bot.reeled, 1);
        cancel(new Error('Fishing cancelled')); // 收竿後 bot.fish() 失敗，不能變成未處理的錯誤
    } finally {
        FISHING_CONFIG.castTimeoutMs = original;
    }
});

test('findWaterTargets：挑水池中央、上方是空氣、不會太近的水面', () => {
    const { Vec3 } = require('vec3');
    const { findWaterTargets } = require('./fishing');
    const registry = require('prismarine-registry')('1.20.4');
    const water = registry.blocksByName.water.id;
    // 5x5 的水池，x = 2..6、z = -2..2，y = 63；(2,63,0) 上面蓋著石頭
    const isPool = (pos) => pos.y === 63 && pos.x >= 2 && pos.x <= 6 && Math.abs(pos.z) <= 2;
    const bot = {
        registry,
        entity: { position: new Vec3(0.5, 64, 0.5) },
        findBlocks: () => {
            const list = [];
            for (let x = 2; x <= 6; x++) for (let z = -2; z <= 2; z++) list.push(new Vec3(x, 63, z));
            return list;
        },
        blockAt(pos) {
            if (isPool(pos)) return { type: water, name: 'water' };
            if (pos.x === 2 && pos.y === 64 && pos.z === 0) return { type: 1, name: 'stone' };
            return { type: 0, name: 'air' };
        }
    };
    const targets = findWaterTargets(bot);
    assert.ok(targets.length > 0);
    assert.ok(!targets.some((pos) => pos.x === 2 && pos.z === 0)); // 上面有東西蓋著
    const best = targets[0];
    assert.ok(best.x >= 3 && best.x <= 5 && Math.abs(best.z) <= 1); // 水池中央那一圈
});
