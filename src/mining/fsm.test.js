const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const fsm = require('./fsm');
const mining = require('./mining');
const storage = require('./storage');
const supplies = require('./supplies');
const signChest = require('./signChest');
const items = require('../core/items');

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

function createBaseBot({ inventory, signText, chestItems = [], emptySlots = 30 }) {
    const signPos = new Vec3(10, 64, 10);
    const chestPos = signPos.offset(1, 0, 0);
    const log = { opens: 0, withdrawals: [], deposits: [] };
    const movements = { canDig: true, allow1by1towers: true, scafoldingBlocks: [1] };
    // 每次開箱時的行為：'ok' 正常、'ignore' 伺服器忽略點擊（不報錯也不移動物品）、'full' 箱子已滿
    const behaviours = [];
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 5 }] },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory, emptySlotCount: () => emptySlots },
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
            log.opens += 1;
            const behaviour = behaviours.shift() || 'ok';
            return {
                containerItems: () => chestItems,
                async withdraw(type, metadata, count) {
                    log.withdrawals.push({ type, count });
                    if (behaviour !== 'ok') return;
                    const item = chestItems.find((i) => i.type === type);
                    inventory.push({ name: item.name, type, count });
                },
                async deposit(type) {
                    if (behaviour === 'full') throw new Error('destination full');
                    log.deposits.push(type);
                    if (behaviour !== 'ok') return;
                    const index = inventory.findIndex((i) => i.type === type);
                    inventory.splice(index, 1);
                },
                close() { }
            };
        }
    };
    return { bot, log, movements, behaviours };
}

// 驗證重試的等待在測試中縮短
Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });

const TOOLS = () => [{ name: 'iron_shovel', type: 2, count: 1 }, { name: 'iron_pickaxe', type: 3, count: 1 }];
const STEAK_STACKS = () => [
    { name: 'cooked_beef', type: 9, count: 15 },
    { name: 'cooked_beef', type: 9, count: 15 }
];

test('checkAndSupply combines steak from several chest stacks', async () => {
    const { bot, log, movements } = createBaseBot({
        inventory: TOOLS(), signText: 'HIRO_NAGA 裝備區', chestItems: STEAK_STACKS()
    });

    assert.equal(await supplies.checkAndSupply(bot, { skipWarp: true }), true);
    assert.deepEqual(log.withdrawals, [{ type: 9, count: 30 }]);
    // 走向箱子時暫時禁止挖掘，結束後要還原
    assert.equal(movements.canDig, true);
    assert.deepEqual(movements.scafoldingBlocks, [1]);
});

test('checkAndSupply retries when the server ignores the first withdraw', async () => {
    const { bot, log, behaviours } = createBaseBot({
        inventory: TOOLS(), signText: 'HIRO_NAGA 裝備區', chestItems: STEAK_STACKS()
    });
    behaviours.push('ignore');

    assert.equal(await supplies.checkAndSupply(bot, { skipWarp: true }), true);
    assert.equal(log.opens, 2);
});

test('checkAndSupply gives up after max attempts when nothing arrives', async () => {
    const { bot, log, behaviours } = createBaseBot({
        inventory: TOOLS(), signText: 'HIRO_NAGA 裝備區', chestItems: STEAK_STACKS()
    });
    behaviours.push('ignore', 'ignore', 'ignore');

    assert.equal(await supplies.checkAndSupply(bot, { skipWarp: true }), false);
    assert.equal(log.opens, signChest.CHEST_RETRY_CONFIG.maxAttempts);
});

test('checkAndSupply does not retry when the chest is out of stock', async () => {
    const { bot, log } = createBaseBot({
        inventory: TOOLS(), signText: 'HIRO_NAGA 裝備區', chestItems: []
    });

    assert.equal(await supplies.checkAndSupply(bot, { skipWarp: true }), false);
    assert.equal(log.opens, 1);
});

test('storeAllItemsToSignChest reports failure when no matching sign exists', async () => {
    const { bot } = createBaseBot({ inventory: [{ name: 'dirt', type: 1, count: 64 }], signText: '別人的告示牌' });

    assert.equal(await storage.storeAllItemsToSignChest(bot), false);
});

test('storeAllItemsToSignChest keeps tools and retries ignored deposits', async () => {
    const inventory = [...TOOLS(), { name: 'dirt', type: 1, count: 64 }];
    const { bot, log, behaviours } = createBaseBot({ inventory, signText: 'HIRO_NAGA 倉儲區' });
    behaviours.push('ignore');

    assert.equal(await storage.storeAllItemsToSignChest(bot), true);
    assert.equal(log.opens, 2);
    assert.deepEqual(inventory.map((i) => i.name), ['iron_shovel', 'iron_pickaxe']);
});

test('storeAllItemsToSignChest stops immediately when the chest is full', async () => {
    const { bot, log, behaviours } = createBaseBot({
        inventory: [{ name: 'dirt', type: 1, count: 64 }], signText: 'HIRO_NAGA 倉儲區', emptySlots: 0
    });
    behaviours.push('full');

    assert.equal(await storage.storeAllItemsToSignChest(bot), false);
    assert.equal(log.opens, 1);
});

test('storeAllItemsToSignChest：倉儲箱全滿、背包只剩 1 格也算滿，傳送去丟雜物再回來', async () => {
    Object.assign(items.TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    Object.assign(storage.TOSS_TRIP_CONFIG, { warpWaitMs: 0 });
    const inventory = [...TOOLS(), { name: 'polished_basalt', type: 7, count: 64 }];
    const { bot, behaviours } = createBaseBot({ inventory, signText: 'HIRO_NAGA 倉儲區', emptySlots: 1 });
    behaviours.push('full');
    const open = bot.openChest.bind(bot);
    // 箱子 54 格全滿
    bot.openChest = async (block) => ({ ...(await open(block)), slots: new Array(54).fill({ name: 'stone' }), inventoryStart: 54 });
    const chats = [];
    const base = bot.entity.position.clone();
    bot.chat = (text) => {
        chats.push(text);
        if (text === storage.TOSS_TRIP_CONFIG.tossWarp) bot.entity.position = new Vec3(500, 70, 500);
        if (text === storage.TOSS_TRIP_CONFIG.backCommand) bot.entity.position = base.clone();
    };
    bot.look = async () => {};
    bot.tossStack = async (item) => { inventory.splice(inventory.indexOf(item), 1); };

    await storage.storeAllItemsToSignChest(bot);
    assert.deepEqual(chats, ['/warp HIRO_QQX', '/back']);
    assert.deepEqual(inventory.map((i) => i.name), ['iron_shovel', 'iron_pickaxe']); // 工具留著
});

test('tossAllItems drops every slot including armor and retries ignored tosses', async () => {
    Object.assign(items.TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    const slots = new Array(46).fill(null);
    slots[0] = { name: 'crafting_preview', slot: 0 };
    slots[6] = { name: 'iron_chestplate', slot: 6 };
    slots[9] = { name: 'dirt', slot: 9 };
    slots[36] = { name: 'iron_shovel', slot: 36 };
    slots[45] = { name: 'cooked_beef', slot: 45 };
    let ignoreNext = true; // 第一次丟棄被伺服器忽略
    const bot = {
        currentWindow: null,
        inventory: { slots },
        async tossStack(item) {
            if (ignoreNext) { ignoreNext = false; return; }
            slots[item.slot] = null;
        }
    };

    const result = await items.tossAllItems(bot);

    assert.deepEqual(result, { tossed: 4, remaining: 0 });
    assert.equal(slots[0].name, 'crafting_preview');
});
