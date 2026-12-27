const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { acceptTask, findFloor } = require('./accept');
const { TASK_CONFIG, createNotices } = require('./shared');

function createBot(hotbar, { backpackFull = false } = {}) {
    const slots = [];
    for (let slot = 9; slot < 36; slot++) slots[slot] = backpackFull ? { name: 'cobweb' } : null;
    hotbar.forEach((name, i) => { slots[36 + i] = name ? { name } : null; });
    const bot = {
        inventory: { hotbarStart: 36, slots },
        entity: { position: new Vec3(0.5, 64, 0.5) },
        chats: [],
        clicks: 0,
        quickBarSlot: null,
        chat(text) { this.chats.push(text); },
        setQuickBarSlot(i) { this.quickBarSlot = i; },
        blockAt: () => ({ name: 'stone', boundingBox: 'block', hardness: 1.5, position: new Vec3(0, 63, 0) }),
        setControlState() { },
        waitForTicks: async () => { },
        lookAt: async () => { },
        swingArm() { },
        async moveSlotItem(from, to) {
            slots[to] = slots[from];
            slots[from] = null;
        },
        _client: { write() { bot.clicks += 0.5; } }
    };
    return bot;
}

test('接任務：快捷欄滿了就把食物挪去背包（工具留著），不用存倉', async () => {
    Object.assign(TASK_CONFIG, { acceptAttempts: 1, acceptVerifyMs: 10, acceptRetryCooldownMs: 10, acceptRelocate: false });
    const bot = createBot(['iron_sword', 'iron_pickaxe', 'cooked_beef', 'iron_shovel', 'fishing_rod', 'iron_axe', 'diamond_sword', 'stone_sword', 'golden_sword']);
    let stored = 0;
    await acceptTask(bot, () => true, createNotices(bot), { storeItems: async () => { stored += 1; } });
    assert.strictEqual(stored, 0);
    assert.strictEqual(bot.quickBarSlot, 2);              // 牛排原本在第 3 格
    assert.strictEqual(bot.inventory.slots[9].name, 'cooked_beef');
    assert.strictEqual(bot.clicks, 1);
});

test('接任務：快捷欄和背包都滿了才存倉，存完再空手點地板', async () => {
    const bot = createBot(Array(9).fill('oak_log'), { backpackFull: true });
    let stored = 0;
    const storeItems = async () => {
        stored += 1;
        bot.inventory.slots[40] = null; // 存倉後第 5 格空出來
    };
    await acceptTask(bot, () => true, createNotices(bot), { storeItems });
    assert.strictEqual(stored, 1);
    assert.strictEqual(bot.quickBarSlot, 4);
    assert.strictEqual(bot.clicks, 1);
});

test('接任務：有空格就不存倉', async () => {
    const bot = createBot(['oak_log', null, 'oak_log']);
    let stored = 0;
    await acceptTask(bot, () => true, createNotices(bot), { storeItems: async () => { stored += 1; } });
    assert.strictEqual(stored, 0);
    assert.strictEqual(bot.quickBarSlot, 1);
});

test('findFloor：站在格子邊緣找隔壁那格、站在半磚上找半磚本身、懸空回傳 null', () => {
    const blocks = new Map();
    const put = (x, y, z, name, extra = {}) => blocks.set(`${x},${y},${z}`, { name, boundingBox: 'block', hardness: 1.5, position: new Vec3(x, y, z), ...extra });
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: (p) => blocks.get(`${p.x},${p.y},${p.z}`) || { name: 'air', boundingBox: 'empty', hardness: 0, position: p } };

    // 腳的整數座標 (0, 63, 0) 是空氣，但身體壓在 x=1 那格上
    put(1, 63, 0, 'stone');
    bot.entity.position = new Vec3(0.9, 64, 0.5);
    assert.strictEqual(findFloor(bot).position.x, 1);

    // 站在 y=63 的下半磚上（腳在 63.5），下面是空氣
    blocks.clear();
    put(0, 63, 0, 'oak_slab');
    bot.entity.position = new Vec3(0.5, 63.5, 0.5);
    assert.strictEqual(findFloor(bot).name, 'oak_slab');

    // 花草一按就壞，不算
    blocks.clear();
    put(0, 63, 0, 'short_grass', { hardness: 0 });
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    assert.strictEqual(findFloor(bot), null);
});

test('isFullCube／plainFloorSpots：樓梯半磚不算普通地板；找旁邊腳下完整、上面兩格空的位置，近的先', () => {
    const { isFullCube, plainFloorSpots } = require('./accept');
    assert.strictEqual(isFullCube({ shapes: [[0, 0, 0, 1, 1, 1]] }), true);
    assert.strictEqual(isFullCube({ shapes: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0.5, 1, 1, 1]] }), false); // 樓梯
    assert.strictEqual(isFullCube({ shapes: [[0, 0, 0, 1, 0.5, 1]] }), false);                       // 半磚
    const stairs = { name: 'nether_brick_stairs', boundingBox: 'block', hardness: 2, shapes: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0.5, 1, 1, 1]] };
    const bot = {
        entity: { position: new Vec3(0.5, 64.5, 0.5) },
        blockAt: (p) => {
            if (p.y === 64 && p.x === 0 && p.z === 0) return { ...stairs, position: p };
            if (p.y === 63 && !(p.x === 0 && p.z === 0)) return { name: 'stone', boundingBox: 'block', hardness: 1.5, shapes: [[0, 0, 0, 1, 1, 1]], position: p };
            if (p.y === 64 && p.x === 1 && p.z === 0) return { name: 'stone', boundingBox: 'block', hardness: 1.5, shapes: [[0, 0, 0, 1, 1, 1]], position: p }; // 擋住東邊
            return { name: 'air', boundingBox: 'empty', hardness: 0, position: p };
        }
    };
    const spots = plainFloorSpots(bot);
    assert.ok(spots.length > 0);
    assert.ok(spots.every((s) => !(s.x === 0 && s.z === 0)));
    assert.ok(!spots.some((s) => s.x === 1 && s.y === 64 && s.z === 0)); // 被擋住的不算
    assert.strictEqual(Math.abs(spots[0].x) + Math.abs(spots[0].z) <= 1 || spots[0].y === 65, true);
});

test('接任務：點了接不到、旁邊也沒地板可換 → 回基地再點一次，都不行才等', async () => {
    const config = require('../../config');
    const { EventEmitter } = require('events');
    const saved = { ...TASK_CONFIG };
    Object.assign(TASK_CONFIG, { acceptAttempts: 1, acceptVerifyMs: 10, acceptRetryCooldownMs: 10, acceptRelocate: true, acceptHomeTiming: { attempts: 1, arriveWaitMs: 50, settleMs: 0 } });
    try {
        const bot = createBot(['oak_log', null]);
        const events = new EventEmitter();
        Object.assign(bot, { on: events.on.bind(events), emit: events.emit.bind(events), removeListener: events.removeListener.bind(events) });
        bot.chat = function chat(text) {
            this.chats.push(text);
            setTimeout(() => this.emit('messagestr', '[系統] 已抵達 公共傳送點', 'system'), 5);
        };
        await acceptTask(bot, () => true, createNotices(bot));
        assert.ok(bot.chats.includes(config.TASK_HOME_COMMAND));
        assert.strictEqual(bot.clicks, 2); // 原地一次、回基地後一次
    } finally {
        Object.assign(TASK_CONFIG, saved);
    }
});

test('接任務：腳下是樓梯（不像在基地）就先回基地再點，不用先點一輪', async () => {
    const config = require('../../config');
    const { EventEmitter } = require('events');
    const saved = { ...TASK_CONFIG };
    Object.assign(TASK_CONFIG, { acceptAttempts: 1, acceptVerifyMs: 10, acceptRetryCooldownMs: 10, acceptRelocate: true, acceptHomeTiming: { attempts: 1, arriveWaitMs: 50, settleMs: 0 } });
    try {
        const bot = createBot(['oak_log', null]);
        const events = new EventEmitter();
        Object.assign(bot, { on: events.on.bind(events), emit: events.emit.bind(events), removeListener: events.removeListener.bind(events) });
        let onStairs = true;
        bot.blockAt = (p) => (onStairs
            ? { name: 'nether_brick_stairs', boundingBox: 'block', hardness: 2, shapes: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0.5, 1, 1, 1]], position: p }
            : { name: 'stone', boundingBox: 'block', hardness: 1.5, position: p });
        const order = [];
        bot._client.write = () => { order.push('click'); bot.clicks += 0.5; };
        bot.chat = (text) => {
            order.push(text);
            onStairs = false;
            setTimeout(() => bot.emit('messagestr', '[系統] 已抵達 公共傳送點', 'system'), 5);
        };
        await acceptTask(bot, () => true, createNotices(bot));
        assert.strictEqual(order[0], config.TASK_HOME_COMMAND); // 先回基地
        assert.strictEqual(order.filter((x) => x === config.TASK_HOME_COMMAND).length, 1); // 點了沒反應也不再回一次
    } finally {
        Object.assign(TASK_CONFIG, saved);
    }
});

test('接任務：腳下是羊毛這種軟地板不點（左鍵在廢土會被挖掉），先回家換硬地板再點', async () => {
    const config = require('../../config');
    const { EventEmitter } = require('events');
    const saved = { ...TASK_CONFIG };
    Object.assign(TASK_CONFIG, { acceptAttempts: 1, acceptVerifyMs: 10, acceptRetryCooldownMs: 10, acceptRelocate: true, acceptHomeTiming: { attempts: 1, arriveWaitMs: 50, settleMs: 0 } });
    try {
        const bot = createBot(['oak_log', null]);
        const events = new EventEmitter();
        Object.assign(bot, { on: events.on.bind(events), emit: events.emit.bind(events), removeListener: events.removeListener.bind(events) });
        let onWool = true;
        bot.blockAt = (p) => (onWool
            ? { name: 'black_wool', boundingBox: 'block', hardness: 0.8, position: p }
            : { name: 'shulker_box', boundingBox: 'block', hardness: 2, position: p });
        const order = [];
        bot._client.write = () => { order.push(onWool ? 'click-wool' : 'click'); bot.clicks += 0.5; };
        bot.chat = (text) => {
            order.push(text);
            onWool = false;
            setTimeout(() => bot.emit('messagestr', '[系統] 已抵達 公共傳送點', 'system'), 5);
        };
        await acceptTask(bot, () => true, createNotices(bot));
        assert.ok(!order.includes('click-wool'), order.join(' → ')); // 羊毛一下都沒點
        assert.strictEqual(order[0], config.TASK_HOME_COMMAND);
        assert.ok(order.includes('click'));
    } finally {
        Object.assign(TASK_CONFIG, saved);
    }
});
