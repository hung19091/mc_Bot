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
    Object.assign(TASK_CONFIG, { acceptAttempts: 1, acceptVerifyMs: 10, acceptRetryCooldownMs: 10 });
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
