const test = require('node:test');
const assert = require('node:assert');
const { moveOffhandToInventory } = require('./storage');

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

test('moveOffhandToInventory：左手空的、或拿的是核心物資（稿子、牛排…）就不動', async () => {
    assert.strictEqual(await moveOffhandToInventory(createBot(null)), true);
    const bot = createBot({ name: 'cooked_beef', count: 10 });
    assert.strictEqual(await moveOffhandToInventory(bot), true);
    assert.strictEqual(bot.inventory.slots[45].name, 'cooked_beef');
});

test('moveOffhandToInventory：背包滿了移不了，回傳 false 讓存倉先存一輪再來', async () => {
    const bot = createBot({ name: 'basalt', count: 20 }, 36);
    assert.strictEqual(await moveOffhandToInventory(bot), false);
    assert.strictEqual(bot.inventory.slots[45].name, 'basalt');
});
