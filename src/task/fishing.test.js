const test = require('node:test');
const assert = require('node:assert');
const { castOnce, FISHING_CONFIG } = require('./fishing');

function createBot(fish) {
    return {
        heldItem: { name: 'fishing_rod' },
        entity: { position: { distanceTo: () => 3 } },
        entities: { 7: { name: 'fishing_bobber', position: { x: 3, y: 63, z: 0, distanceTo: () => 3, offset() { return this; } } } },
        blockAt: () => ({ name: 'water' }),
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

test('castOnce：浮標落在地上（沒進水）就收竿，不用等滿逾時', async () => {
    const original = { ...FISHING_CONFIG };
    Object.assign(FISHING_CONFIG, { landCheckMs: 10, castTimeoutMs: 5000 });
    try {
        const bot = createBot(() => new Promise(() => {}));
        bot.blockAt = () => ({ name: 'gravel' });
        const startedAt = Date.now();
        assert.strictEqual(await castOnce(bot, () => true), false);
        assert.strictEqual(bot.reeled, 1);
        assert.ok(Date.now() - startedAt < 1000);
    } finally {
        Object.assign(FISHING_CONFIG, original);
    }
});

test('findWaterTargets：視線被柵欄擋住的水面不選', () => {
    const { Vec3 } = require('vec3');
    const { findWaterTargets } = require('./fishing');
    const registry = require('prismarine-registry')('1.20.4');
    const water = registry.blocksByName.water.id;
    const pool = [new Vec3(4, 63, 0), new Vec3(-4, 63, 0)];
    const bot = {
        registry,
        entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
        findBlocks: () => pool,
        blockAt: (pos) => (pos.y === 63 && pool.some((p) => p.x === pos.x && p.z === pos.z)
            ? { type: water, name: 'water' } : { type: 0, name: 'air' }),
        world: {
            // +x 方向 2 格處有柵欄
            raycast: (from, dir) => (dir.x > 0 ? { position: new Vec3(2, 64, 0), intersect: new Vec3(2, 64.8, 0.5) } : null)
        }
    };
    const targets = findWaterTargets(bot);
    assert.deepStrictEqual(targets.map((pos) => pos.x), [-4]);
});

test('castOnce：浮標 biting 變成 true 就收竿，不用等水花', async () => {
    const { EventEmitter } = require('node:events');
    const registry = require('prismarine-registry')('1.20.4');
    const index = registry.entitiesByName.fishing_bobber.metadataKeys.indexOf('biting');
    const bot = Object.assign(new EventEmitter(), createBot(() => new Promise(() => {})), { registry });
    const bobber = bot.entities[7];
    bobber.metadata = [];
    setTimeout(() => {
        bot.emit('entityUpdate', { name: 'fishing_bobber', metadata: { [index]: true } }); // 別人的浮標，不理
        assert.strictEqual(bot.reeled, 0);
        bobber.metadata[index] = true;
        bot.emit('entityUpdate', bobber);
    }, 10);
    assert.strictEqual(await castOnce(bot, () => true), true);
    assert.strictEqual(bot.reeled, 1);
    assert.strictEqual(bot.listenerCount('entityUpdate'), 0);
});

test('釣魚：任務模式在跑時身上釣竿全壞了，發出 NEED_TOOL_EVENT（回去重新借），不原地等', async () => {
    const { EventEmitter } = require('node:events');
    const { startFishingLoop, stopFishingLoop } = require('./fishing');
    const { NEED_TOOL_EVENT } = require('./harvest');
    const bot = Object.assign(new EventEmitter(), { inventory: { items: () => [] }, entities: {}, heldItem: null, clearControlStates() { } });
    const events = [];
    bot.on(NEED_TOOL_EVENT, (e) => events.push(e));
    startFishingLoop(bot, {});
    await new Promise((r) => setTimeout(r, 30));
    stopFishingLoop();
    assert.deepStrictEqual(events.map((e) => e.tool), ['fishing_rod']);
});
