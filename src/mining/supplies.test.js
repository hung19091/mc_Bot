const test = require('node:test');
const assert = require('node:assert');
const { slotsNeededForSupplies } = require('./supplies');
const { tossJunkElsewhere, TOSS_TRIP_CONFIG: SUPPLY_CONFIG } = require('./storage');
const { TOSS_CONFIG } = require('../core/items');
const { Vec3 } = require('vec3');

test('slotsNeededForSupplies：缺的工具各 1 格，牛排放不進現有那疊才多 1 格', () => {
    const bot = (items) => ({ inventory: { items: () => items } });
    assert.strictEqual(slotsNeededForSupplies(bot([])), 3);
    assert.strictEqual(slotsNeededForSupplies(bot([{ name: 'diamond_shovel', count: 1 }, { name: 'cooked_beef', count: 10 }])), 1); // 鎬子；牛排補到 64 放得進
    assert.strictEqual(slotsNeededForSupplies(bot([{ name: 'diamond_shovel', count: 1 }, { name: 'diamond_pickaxe', count: 1 }, { name: 'cooked_beef', count: 64 }])), 0);
});

function tossBot({ backWorks = true } = {}) {
    const BASE = new Vec3(0, 64, 0);
    const AWAY = new Vec3(500, 70, 500);
    let items = [{ name: 'end_stone', count: 64 }, { name: 'dirt', count: 5 }, { name: 'diamond_pickaxe', count: 1 }];
    const chats = [];
    const tossedAt = [];
    const bot = {
        entity: { position: BASE.clone(), yaw: 0 },
        currentWindow: null,
        inventory: { items: () => items, emptySlotCount: () => 0 },
        look: async () => {},
        tossStack: async (item) => { tossedAt.push(bot.entity.position.clone()); items = items.filter((it) => it !== item); },
        chat(text) {
            chats.push(text);
            if (text === SUPPLY_CONFIG.tossWarp) bot.entity.position = AWAY.clone();
            if (text === SUPPLY_CONFIG.backCommand && backWorks) bot.entity.position = BASE.clone();
            if (text === '/warp HIRO_QQX_2') bot.entity.position = BASE.clone();
        }
    };
    return { bot, chats, tossedAt, AWAY, BASE, items: () => items };
}

test('tossJunkElsewhere：傳送到 HIRO_QQX 丟剛好夠的雜物，再 /back 回來', async () => {
    Object.assign(SUPPLY_CONFIG, { warpWaitMs: 0 });
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    const { bot, chats, tossedAt, AWAY, BASE, items } = tossBot();
    assert.deepStrictEqual(await tossJunkElsewhere(bot, 1, () => false), ['dirt×5']);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX', '/back']);
    assert.ok(tossedAt.every((pos) => pos.equals(AWAY)));   // 在傳送過去的地方丟
    assert.ok(bot.entity.position.equals(BASE));
    assert.deepStrictEqual(items().map((it) => it.name), ['end_stone', 'diamond_pickaxe']);
});

test('tossJunkElsewhere：/back 沒回到原處就用回基地的 warp', async () => {
    Object.assign(SUPPLY_CONFIG, { warpWaitMs: 0 });
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    const { bot, chats } = tossBot({ backWorks: false });
    await tossJunkElsewhere(bot, 1, () => false);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX', '/back', '/warp HIRO_QQX_2']);
});
