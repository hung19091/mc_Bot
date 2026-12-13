const test = require('node:test');
const assert = require('node:assert');
const { windowTitle, listWindowItems } = require('./windowText');

const bot = { registry: require('prismarine-registry')('1.20.4') };

test('windowTitle 把 NBT 物件與 JSON 字串標題轉成純文字', () => {
    assert.strictEqual(windowTitle(bot, { title: { type: 'string', value: '§6玩家位置' } }), '玩家位置');
    assert.strictEqual(windowTitle(bot, { title: '{"text":"玩家位置","color":"gold"}' }), '玩家位置');
    assert.strictEqual(windowTitle(bot, { title: '一般文字' }), '一般文字');
});

test('listWindowItems 用自訂名稱與說明，沒有自訂名稱時用物品原名', () => {
    const window = {
        containerItems: () => [
            {
                slot: 13, count: 1, name: 'ender_pearl', displayName: 'Ender Pearl',
                customName: '{"text":"點我傳送","color":"green"}',
                customLore: ['{"text":"前往 meind12123"}', '{"text":""}']
            },
            { slot: 0, count: 1, name: 'black_stained_glass_pane', displayName: 'Black Stained Glass Pane' }
        ]
    };

    const items = listWindowItems(bot, window).map(({ slot, name, lore }) => ({ slot, name, lore }));
    assert.deepStrictEqual(items, [
        { slot: 13, name: '點我傳送', lore: ['前往 meind12123'] },
        { slot: 0, name: 'Black Stained Glass Pane', lore: [] }
    ]);
});
