const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const fsm = require('./fsm');
const mining = require('./mining');
const storage = require('./storage');
const supplies = require('./supplies');

// 測試不需要真的等傳送
fsm.LOOP_CONFIG.teleportWaitMs = 0;

function createMiningRuntime(overrides = {}) {
    const calls = { errors: 0, setIsInWild: [], progress: 0, targetCount: null };
    const runtime = {
        config: { ...mining.MINING_CONFIG, pathTimeoutMs: 20, digTimeoutMs: 20 },
        state: {
            markMiningProgress() { calls.progress += 1; },
            setIsInWild(value) { calls.setIsInWild.push(value); },
            resetCollectErrorCount() { calls.errors = 0; },
            incrementCollectErrorCount() { calls.errors += 1; return calls.errors; },
            setTargetCount(count) { calls.targetCount = count; },
            shouldInterrupt() { return false; },
            ...overrides
        }
    };
    return { runtime, calls };
}

function createMiningBot({ dirtPositions, goto, dig }) {
    const calls = { goto: 0, dig: 0, setGoalNull: 0, stopDigging: 0 };
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        registry: { blocksByName: { dirt: { id: 1 } } },
        heldItem: { name: 'iron_shovel' },
        inventory: { items: () => [{ name: 'iron_shovel', count: 1 }] },
        pathfinder: {
            setGoal(goal) { if (goal === null) calls.setGoalNull += 1; },
            goto() { calls.goto += 1; return goto ? goto() : Promise.resolve(); }
        },
        findBlocks: () => dirtPositions,
        blockAt: (pos) => ({ position: pos, name: 'dirt' }),
        dig() { calls.dig += 1; return dig ? dig() : Promise.resolve(); },
        stopDigging() { calls.stopDigging += 1; },
        clearControlStates() { }
    };
    return { bot, calls };
}

test('shouldRtpForMiningStuck triggers after the idle threshold', () => {
    fsm.state.isLoopRunning = true;
    fsm.state.isInWild = true;
    fsm.state.currentState = 'Mine';
    fsm.state.lastMiningTargetCount = 5;
    fsm.state.miningLastPosition = { x: 10, y: 64, z: 20 };
    fsm.state.miningIdleSince = Date.now() - 30000;

    const bot = { entity: { position: { x: 10, y: 64, z: 20 } } };
    assert.equal(fsm.shouldRtpForMiningStuck(bot), true);
});

test('mining progress resets the idle timer', () => {
    fsm.state.isLoopRunning = true;
    fsm.state.isInWild = true;
    fsm.state.currentState = 'Mine';
    fsm.state.miningLastPosition = { x: 0, y: 0, z: 0 };
    fsm.state.miningIdleSince = Date.now() - 1000;
    fsm.state.miningIdleWarningShown = true;

    fsm.markMiningProgress({ entity: { position: { x: 10, y: 64, z: 20 } } });

    assert.deepEqual(fsm.state.miningLastPosition, { x: 10, y: 64, z: 20 });
    assert.ok(Date.now() - fsm.state.miningIdleSince < 1000);
    assert.equal(fsm.state.miningIdleWarningShown, false);
});

test('runEscape immediately re-enters mining after teleport', async () => {
    const originalRunMineStep = mining.runMineStep;
    let mined = false;
    mining.runMineStep = async () => { mined = true; };

    try {
        const bot = {
            pathfinder: { setGoal() { } },
            chat() { },
            clearControlStates() { },
            async waitForChunksToLoad() { }
        };

        fsm.state.isInWild = false;
        await fsm.runEscape(bot);

        assert.equal(mined, true);
        assert.equal(fsm.state.isInWild, true);
        assert.equal(fsm.state.currentState, 'Mine');
    } finally {
        mining.runMineStep = originalRunMineStep;
    }
});

test('stopLoop cancels an escape that is still teleporting', async () => {
    const originalRunMineStep = mining.runMineStep;
    const originalWait = fsm.LOOP_CONFIG.teleportWaitMs;
    let mined = false;
    mining.runMineStep = async () => { mined = true; };
    fsm.LOOP_CONFIG.teleportWaitMs = 50;

    try {
        const bot = {
            pathfinder: { setGoal() { } },
            chat() { },
            clearControlStates() { },
            async waitForChunksToLoad() { }
        };
        fsm.state.bot = bot;
        fsm.state.isLoopRunning = true;

        const escape = fsm.runEscape(bot);
        fsm.stopLoop();
        await escape;

        assert.equal(mined, false);
        assert.equal(fsm.state.isLoopRunning, false);
    } finally {
        mining.runMineStep = originalRunMineStep;
        fsm.LOOP_CONFIG.teleportWaitMs = originalWait;
    }
});

test('runMineStep halts digging and counts an error when dig times out', async () => {
    const { bot, calls } = createMiningBot({
        dirtPositions: [new Vec3(1, 64, 1)],
        dig: () => new Promise(() => { })
    });
    const { runtime, calls: runtimeCalls } = createMiningRuntime();

    await mining.runMineStep(bot, runtime);

    assert.equal(calls.dig, 1);
    assert.ok(calls.stopDigging >= 1);
    assert.ok(calls.setGoalNull >= 1);
    assert.equal(runtimeCalls.errors, 1);
    assert.equal(runtimeCalls.progress, 0);
});

test('runMineStep does nothing once interrupted', async () => {
    const { bot, calls } = createMiningBot({ dirtPositions: [new Vec3(1, 64, 1)] });
    const { runtime } = createMiningRuntime({ shouldInterrupt: () => true });

    await mining.runMineStep(bot, runtime);

    assert.equal(calls.goto, 0);
    assert.equal(calls.dig, 0);
});

test('runMineStep filters out-of-range heights and mines the nearest dirt', async () => {
    const dug = [];
    const { bot } = createMiningBot({ dirtPositions: [] });
    bot.findBlocks = () => [
        new Vec3(0, 70, 0),   // 太高
        new Vec3(0, 55, 0),   // 太低
        new Vec3(5, 64, 5),
        new Vec3(2, 63, 1)
    ];
    bot.dig = (block) => { dug.push(block.position); return Promise.resolve(); };
    const { runtime, calls } = createMiningRuntime();

    await mining.runMineStep(bot, runtime);

    assert.equal(calls.targetCount, 2);
    assert.deepEqual(dug, [new Vec3(2, 63, 1)]);
    assert.equal(calls.progress, 1);
});

function createBaseBot({ inventory, signText, chestItems = [] }) {
    const signPos = new Vec3(10, 64, 10);
    const chestPos = signPos.offset(1, 0, 0);
    const withdrawals = [];
    const movements = { canDig: true, allow1by1towers: true, scafoldingBlocks: [1] };
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 5 }] },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory, emptySlotCount: () => 30 },
        pathfinder: { movements, setGoal() { }, goto: () => Promise.resolve() },
        findBlocks: () => [signPos],
        blockAt(pos) {
            if (pos.equals(signPos)) return { name: 'oak_sign', getSignText: () => [signText, ''] };
            if (pos.equals(chestPos)) return { name: 'chest', position: chestPos };
            return { name: 'air' };
        },
        chat() { },
        stopDigging() { },
        clearControlStates() { },
        async openChest() {
            return {
                containerItems: () => chestItems,
                async withdraw(type, metadata, count) {
                    withdrawals.push({ type, count });
                    inventory.push({ name: 'cooked_beef', type, count });
                },
                async deposit() { },
                close() { }
            };
        }
    };
    return { bot, withdrawals, movements };
}

test('checkAndSupply combines steak from several chest stacks', async () => {
    const { bot, withdrawals, movements } = createBaseBot({
        inventory: [{ name: 'iron_shovel', count: 1 }, { name: 'iron_pickaxe', count: 1 }],
        signText: 'HIRO_NAGA 裝備區',
        chestItems: [
            { name: 'cooked_beef', type: 9, count: 15 },
            { name: 'cooked_beef', type: 9, count: 15 }
        ]
    });

    const ok = await supplies.checkAndSupply(bot, { skipWarp: true });

    assert.equal(ok, true);
    assert.deepEqual(withdrawals, [{ type: 9, count: 30 }]);
    // 走向箱子時暫時禁止挖掘，結束後要還原
    assert.equal(movements.canDig, true);
    assert.deepEqual(movements.scafoldingBlocks, [1]);
});

test('storeAllItemsToSignChest reports failure when no matching sign exists', async () => {
    const { bot } = createBaseBot({ inventory: [], signText: '別人的告示牌' });

    assert.equal(await storage.storeAllItemsToSignChest(bot), false);
});

test('storeAllItemsToSignChest reports failure when inventory is still full', async () => {
    const { bot } = createBaseBot({
        inventory: [{ name: 'dirt', type: 1, count: 64 }],
        signText: 'HIRO_NAGA 倉儲區'
    });
    bot.inventory.emptySlotCount = () => 0;

    assert.equal(await storage.storeAllItemsToSignChest(bot), false);
});
