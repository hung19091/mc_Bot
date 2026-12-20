const test = require('node:test');
const assert = require('node:assert');
const { moveOffhandToInventory, discardJunk, chestHasEmptySlot } = require('./storage');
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

test('moveOffhandToInventory：左手空的不動；核心物資（稿子、牛排…）也移回背包，補給檢查和挑工具才看得到', async () => {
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
