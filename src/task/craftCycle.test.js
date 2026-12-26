const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const cycle = require('./craftCycle');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 假 bot：背包用 { 物品: 數量 } 記，36 格。 */
function createBot(start = {}) {
    const bot = new EventEmitter();
    const bag = { ...start };
    bot.entity = {};
    bot.registry = { itemsByName: { redstone: { stackSize: 64 }, redstone_block: { stackSize: 64 } } };
    bot.bag = bag;
    bot.inventory = {
        items: () => Object.entries(bag).filter(([, n]) => n > 0).flatMap(([name, n]) => {
            const stacks = [];
            for (let left = n; left > 0; left -= 64) stacks.push({ name, count: Math.min(64, left) });
            return stacks;
        }),
        emptySlotCount: () => 36 - bot.inventory.items().length
    };
    bot.clearControlStates = () => {};
    bot.pathfinder = { setGoal() {}, stop() {} };
    return bot;
}

/** 合成：紅石粉 9 個 → 紅石方塊 1 個；拆：方塊 1 個 → 紅石粉 9 個。rounds 輪後停下（模擬任務完成）。 */
function deps(bot, { chestStock = 1000, storageStock = 0, rounds = 2 } = {}) {
    const log = { taken: 0, storage: 0, stations: 0, rounds: 0 };
    return {
        log,
        ensureShard: async () => ({ ok: true }),
        warpHome: async () => { log.stations += 1; return true; },
        make: { findStationTable: () => ({}), openStationTable: async () => ({}) },
        findSignChests: () => [{ position: { x: 1, y: 2, z: 3 } }],
        takeFromSignChest: async (b, sign, name, amount) => {
            const n = Math.min(amount, chestStock);
            chestStock -= n;
            bot.bag[name] = (bot.bag[name] || 0) + n;
            log.taken += n;
            return { got: n, chest: n > 0 ? [1, 2, 3] : null };
        },
        takeFromStorage: async (b, name, amount) => {
            const n = Math.min(amount, storageStock);
            storageStock -= n;
            bot.bag[name] = (bot.bag[name] || 0) + n;
            log.storage += n;
            return n > 0 ? { ok: true, got: n } : { ok: false, got: 0, reason: '倉庫的紅石粉箱子裡沒有了' };
        },
        harvest: {
            craftAll: async (b, item) => {
                if (item === 'redstone_block') {
                    const n = Math.floor((bot.bag.redstone || 0) / 9);
                    bot.bag.redstone -= n * 9;
                    bot.bag.redstone_block = (bot.bag.redstone_block || 0) + n;
                    return n;
                }
                const n = bot.bag.redstone_block || 0;
                bot.bag.redstone_block = 0;
                bot.bag.redstone = (bot.bag.redstone || 0) + n * 9;
                log.rounds += 1;
                if (log.rounds >= rounds) cycle.stopCraftCycle(); // 任務完成，任務模式停掉背景工作
                return n * 9;
            }
        }
    };
}

const OPTIONS = { item: 'redstone_block', from: 'redstone', sign: '紅石', stacks: 9, shard: 37, station: '/homes craft' };

test('合成循環：拿 9 組紅石粉，合成紅石方塊再拆回來，一直重複；拿過的箱子記進借用紀錄（任務結束放回去）', async () => {
    const bot = createBot();
    const d = deps(bot, { rounds: 3 });
    const borrowed = [];
    assert.ok(cycle.startCraftCycle(bot, { ...OPTIONS, borrowed }, d));
    await wait(50);
    assert.strictEqual(d.log.rounds, 3);
    assert.strictEqual(d.log.taken, 576); // 只拿一次 9 組，之後拆回來的一直用
    assert.strictEqual(bot.bag.redstone, 576);
    assert.deepStrictEqual(borrowed, [{ chest: [1, 2, 3], sign: '紅石', names: ['redstone'], uncraft: { item: 'redstone_block', into: 'redstone' }, warp: '/homes craft' }]);
});

test('合成循環：合成區紅石箱子沒了，去地下倉儲拿再回合成區接著做', async () => {
    const bot = createBot();
    const d = deps(bot, { chestStock: 0, storageStock: 600, rounds: 1 });
    const borrowed = [];
    cycle.startCraftCycle(bot, { ...OPTIONS, borrowed }, d);
    await wait(50);
    assert.strictEqual(d.log.storage, 576);
    assert.strictEqual(d.log.stations, 2); // 一開始一次、從倉儲回來一次
    assert.strictEqual(d.log.rounds, 1);
    assert.strictEqual(borrowed.length, 1); // 倉儲拿來的也算借的，任務結束放進合成區的紅石箱子
});

test('合成循環：合成區和地下倉儲都沒有紅石粉 → 發出做不下去的事件（任務模式寫卡住記錄、跳過任務）', async () => {
    const bot = createBot();
    const d = deps(bot, { chestStock: 0, storageStock: 0 });
    let reason = null;
    bot.on(cycle.GIVE_UP_EVENT, (e) => { reason = e.reason; });
    cycle.startCraftCycle(bot, { ...OPTIONS, borrowed: [] }, d);
    await wait(50);
    assert.match(reason, /合成區「紅石」箱子和地下倉儲都沒有紅石粉了/);
    assert.strictEqual(d.log.rounds, 0);
});

test('合成循環：合成區沒有工作台也是做不下去', async () => {
    const bot = createBot();
    const d = deps(bot);
    d.make.findStationTable = () => null;
    let reason = null;
    bot.on(cycle.GIVE_UP_EVENT, (e) => { reason = e.reason; });
    cycle.startCraftCycle(bot, { ...OPTIONS, borrowed: [] }, d);
    await wait(50);
    assert.match(reason, /沒有工作台/);
});
