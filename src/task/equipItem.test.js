const test = require('node:test');
const assert = require('node:assert');
const { equipToHand } = require('./equipItem');

/** 假背包：左鍵點一下就是游標和那格交換；伺服器永遠不回應（點擊的 promise 不會結束）。 */
function createBot(placements, quickBarSlot = 0) {
    const slots = new Array(46).fill(null);
    for (const [slot, name] of placements) slots[slot] = { type: name.length, name, slot, count: 1 };
    const inventory = {
        slots,
        selectedItem: null,
        firstEmptySlotRange(start, end) {
            for (let i = start; i < end; i++) if (!slots[i]) return i;
            return null;
        }
    };
    const bot = {
        inventory,
        quickBarSlot,
        currentWindow: null,
        get heldItem() { return slots[36 + bot.quickBarSlot]; },
        setQuickBarSlot(i) { bot.quickBarSlot = i; },
        clickWindow(slot) {
            [slots[slot], inventory.selectedItem] = [inventory.selectedItem, slots[slot]];
            if (slots[slot]) slots[slot].slot = slot;
            return new Promise(() => {});
        }
    };
    return bot;
}

test('equipToHand：工作台在背包、快捷欄有空格，搬過去並切到那格（伺服器不回應也不會卡住）', async () => {
    const bot = createBot([[36, 'diamond_sword'], [20, 'crafting_table']]);
    assert.strictEqual(await equipToHand(bot, bot.inventory.slots[20]), true);
    assert.strictEqual(bot.heldItem.name, 'crafting_table');
    assert.strictEqual(bot.inventory.slots[36].name, 'diamond_sword');
});

test('equipToHand：快捷欄滿了就換掉目前那格，換下來的放回背包原位', async () => {
    const full = Array.from({ length: 9 }, (_, i) => [36 + i, `item${i}`]);
    const bot = createBot([...full, [20, 'crafting_table']], 3);
    assert.strictEqual(await equipToHand(bot, bot.inventory.slots[20]), true);
    assert.strictEqual(bot.heldItem.name, 'crafting_table');
    assert.strictEqual(bot.inventory.slots[20].name, 'item3');
    assert.strictEqual(bot.inventory.selectedItem, null);
});

test('equipToHand：已經在快捷欄就只切過去', async () => {
    const bot = createBot([[40, 'shears']]);
    assert.strictEqual(await equipToHand(bot, bot.inventory.slots[40]), true);
    assert.strictEqual(bot.quickBarSlot, 4);
});
