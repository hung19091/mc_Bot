const test = require('node:test');
const assert = require('node:assert');
const { moveOffhandToInventory, discardJunk, chestHasEmptySlot, makeRoomByTossing, tossYaw } = require('./storage');
const { isKeepItem, TOSS_CONFIG } = require('../core/items');

/** 假背包：左鍵點一下就是游標和那格交換；伺服器永遠不回應（點擊的 promise 不會結束）。 */
function createBot(offhand, filled = 0) {
    const slots = new Array(46).fill(null);
    for (let i = 0; i < filled; i++) slots[9 + i] = { name: 'stone', count: 64 };
    slots[45] = offhand;
    const inventory = {
        slots,
        selectedItem: null,
        firstEmptySlotRange(start, end) {
            for (let i = start; i < end; i++) if (!slots[i]) return i;
            return null;
        }
    };
    return {
        inventory,
        currentWindow: null,
        clickWindow(slot) {
            [slots[slot], inventory.selectedItem] = [inventory.selectedItem, slots[slot]];
            return new Promise(() => {});
        }
    };
}

test('moveOffhandToInventory：左手的玄武岩移到背包空格（伺服器不回應也不會卡住）', async () => {
    const bot = createBot({ name: 'basalt', count: 20 });
    assert.strictEqual(await moveOffhandToInventory(bot), true);
    assert.strictEqual(bot.inventory.slots[45], null);
    assert.deepStrictEqual(bot.inventory.slots[9], { name: 'basalt', count: 20 });
    assert.strictEqual(bot.inventory.selectedItem, null);
});

test('moveOffhandToInventory：左手空的不動；核心物資（鎬子、牛排…）也移回背包，補給檢查和挑工具才看得到', async () => {
    assert.strictEqual(await moveOffhandToInventory(createBot(null)), true);
    const bot = createBot({ name: 'iron_pickaxe', count: 1 });
    assert.strictEqual(await moveOffhandToInventory(bot), true);
    assert.strictEqual(bot.inventory.slots[45], null);
    assert.strictEqual(bot.inventory.slots[9].name, 'iron_pickaxe');
});

test('moveOffhandToInventory：背包滿了移不了，回傳 false 讓存倉先存一輪再來', async () => {
    const bot = createBot({ name: 'basalt', count: 20 }, 36);
    assert.strictEqual(await moveOffhandToInventory(bot), false);
    assert.strictEqual(bot.inventory.slots[45].name, 'basalt');
});

test('isKeepItem：工具武器盔甲、牛排、貴重物品、有附魔的留著；一般方塊丟掉', () => {
    for (const name of ['diamond_pickaxe', 'iron_shovel', 'netherite_sword', 'diamond_chestplate', 'cooked_beef', 'shears',
        'totem_of_undying', 'elytra', 'diamond', 'netherite_ingot', 'red_shulker_box', 'shulker_box', 'crafting_table']) {
        assert.strictEqual(isKeepItem({ name }), true, name);
    }
    for (const name of ['basalt', 'cobblestone', 'dirt', 'polished_basalt', 'bone_meal', 'wheat', 'rotten_flesh']) {
        assert.strictEqual(isKeepItem({ name }), false, name);
    }
    assert.strictEqual(isKeepItem({ name: 'book', enchants: [{ name: 'mending', lvl: 1 }] }), true);
    // 怪物掉的廢裝：皮、鐵、金、鎖鏈盔甲，有附魔也丟
    for (const name of ['leather_helmet', 'iron_chestplate', 'golden_leggings', 'chainmail_boots']) {
        assert.strictEqual(isKeepItem({ name, enchants: [{ name: 'protection', lvl: 1 }] }), false, name);
    }
    assert.strictEqual(isKeepItem({ name: 'netherite_helmet' }), true);
    assert.strictEqual(isKeepItem({ name: 'iron_pickaxe' }), true); // 鐵工具照留
});

test('chestHasEmptySlot：只看箱子那部分，不算玩家背包', () => {
    const full = { inventoryStart: 3, slots: [{}, {}, {}, null, null] };
    assert.strictEqual(chestHasEmptySlot(full), false);
    assert.strictEqual(chestHasEmptySlot({ inventoryStart: 3, slots: [{}, null, {}, {}] }), true);
    assert.strictEqual(chestHasEmptySlot(null), null);
});

test('discardJunk：只丟雜物，留下必要物資與貴重物品', async () => {
    const saved = { ...TOSS_CONFIG };
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    try {
        let items = [
            { name: 'basalt', count: 64 }, { name: 'basalt', count: 30 }, { name: 'diamond_pickaxe', count: 1 },
            { name: 'cooked_beef', count: 40 }, { name: 'dirt', count: 64 }, { name: 'diamond', count: 5 }
        ];
        const bot = {
            currentWindow: null,
            inventory: { items: () => items },
            tossStack: async (item) => { items = items.filter((it) => it !== item); }
        };
        const result = await discardJunk(bot);
        assert.deepStrictEqual(result.tossed, ['basalt×94', 'dirt×64']);
        assert.deepStrictEqual(result.kept, ['diamond_pickaxe', 'cooked_beef', 'diamond']);
        assert.deepStrictEqual(items.map((it) => it.name), ['diamond_pickaxe', 'cooked_beef', 'diamond']);
    } finally {
        Object.assign(TOSS_CONFIG, saved);
    }
});

test('makeRoomByTossing：只丟剛好夠空出的格數，少的那疊先丟；背對箱子斜上丟', async () => {
    const { Vec3 } = require('vec3');
    const saved = { ...TOSS_CONFIG };
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    try {
        let items = [
            { name: 'end_stone', count: 64 }, { name: 'end_stone', count: 12 }, { name: 'diamond_shovel', count: 1 },
            { name: 'cooked_beef', count: 40 }, { name: 'dirt', count: 3 }
        ];
        let looked = null;
        const bot = {
            currentWindow: null,
            entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
            inventory: { items: () => items, emptySlotCount: () => 0 },
            look: async (yaw, pitch) => { looked = { yaw, pitch }; },
            tossStack: async (item) => { items = items.filter((it) => it !== item); }
        };
        // 箱子在正北（-z），丟的方向要朝南（+z）：yaw = π
        assert.deepStrictEqual(await makeRoomByTossing(bot, 2, new Vec3(0.5, 64, -4.5)), ['dirt×3', 'end_stone×12']);
        assert.ok(Math.abs(Math.abs(looked.yaw) - Math.PI) < 1e-9);
        assert.ok(looked.pitch > 0);
        assert.deepStrictEqual(items.map((it) => `${it.name}×${it.count}`), ['end_stone×64', 'diamond_shovel×1', 'cooked_beef×40']);
        bot.inventory.emptySlotCount = () => 2;
        assert.deepStrictEqual(await makeRoomByTossing(bot, 2), []); // 空格夠了就不丟
    } finally {
        Object.assign(TOSS_CONFIG, saved);
    }
});

test('tossYaw：背後是牆就轉 45 度找空曠的方向', () => {
    const { Vec3 } = require('vec3');
    const wallZ = 2; // 南邊 z=2 有一道牆
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
        blockAt: (pos) => ({ boundingBox: Math.floor(pos.z) === wallZ && Math.abs(Math.floor(pos.x)) <= 0 ? 'block' : 'empty' })
    };
    const yaw = tossYaw(bot, new Vec3(0.5, 64, -4.5));
    assert.ok(Math.abs(Math.abs(yaw) - Math.PI) > 0.1);       // 不是正後方
    assert.ok(Math.abs(Math.abs(yaw) - Math.PI) < Math.PI / 4 + 1e-9); // 只轉 45 度
});

test('makeRoomByTossing keepNames：合成要用的材料不丟', async () => {
    const saved = { ...TOSS_CONFIG };
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });
    try {
        let items = [{ name: 'cobblestone', count: 3 }, { name: 'polished_basalt', count: 64 }, { name: 'crafting_table', count: 1 }];
        const bot = {
            currentWindow: null,
            entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0 },
            inventory: { items: () => items, emptySlotCount: () => 0 },
            look: async () => {},
            tossStack: async (item) => { items = items.filter((it) => it !== item); }
        };
        assert.deepStrictEqual(await makeRoomByTossing(bot, Infinity, null, ['cobblestone']), ['polished_basalt×64']);
        assert.deepStrictEqual(items.map((it) => it.name), ['cobblestone', 'crafting_table']);
    } finally {
        Object.assign(TOSS_CONFIG, saved);
    }
});

test('findSignChests：倉儲區有好幾個箱子，全部找出來、近的在前', () => {
    const { findSignChests } = require('./signChest');
    const config = require('../../config');
    const { Vec3 } = require('vec3');
    const signs = { '0,64,0': `${config.SIGN_OWNER} 倉儲區`, '10,64,0': `${config.SIGN_OWNER} 倉儲區`, '5,64,0': `${config.SIGN_OWNER} 裝備區` };
    const chests = new Set(['1,64,0', '11,64,0', '6,64,0']);
    const bot = {
        entity: { position: new Vec3(12, 64, 0) },
        registry: { blocksArray: [{ name: 'oak_wall_sign', id: 1 }] },
        findBlocks: () => Object.keys(signs).map((k) => new Vec3(...k.split(',').map(Number))),
        blockAt(pos) {
            const key = `${pos.x},${pos.y},${pos.z}`;
            if (signs[key]) return { name: 'oak_wall_sign', signText: signs[key], position: pos };
            if (chests.has(key)) return { name: 'chest', position: pos };
            return { name: 'air', position: pos };
        }
    };
    assert.deepStrictEqual(findSignChests(bot, '倉儲區').map((c) => c.position.x), [11, 1]);
});
