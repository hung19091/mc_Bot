const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { holdItem, placedInstead, HOLD_CONFIG } = require('./holdItem');

test('holdItem：要搬背包的換手等伺服器更正；本地以為拿到、伺服器退回成石頭就再換一次', async () => {
    const saved = { ...HOLD_CONFIG };
    Object.assign(HOLD_CONFIG, { retryMs: 1, quietMs: 30, maxSettleMs: 500 });
    const client = new EventEmitter();
    const stone = { name: 'stone', slot: 36 };
    const hopper = { name: 'hopper', slot: 20 };
    const bot = { _client: client, heldItem: stone, inventory: { items: () => [stone, hopper] } };
    let equips = 0;
    bot.equip = async (item) => {
        equips += 1;
        bot.heldItem = item; // 本地先假設成功
        if (equips === 1) setTimeout(() => { bot.heldItem = stone; client.emit('window_items', { windowId: 0 }); }, 10); // 伺服器退回
    };
    try {
        assert.strictEqual(await holdItem(bot, 'hopper'), true);
        assert.strictEqual(equips, 2);
        assert.strictEqual(bot.heldItem.name, 'hopper');
    } finally {
        Object.assign(HOLD_CONFIG, saved);
    }
});

test('placedInstead：那格變成別的方塊才說明', () => {
    const air = new Set(['air']);
    const world = { a: { name: 'stone' }, b: { name: 'air' }, c: { name: 'hopper' } };
    const bot = { blockAt: (p) => world[p] };
    assert.match(placedInstead(bot, 'a', 'hopper', air), /變成了 stone/);
    assert.strictEqual(placedInstead(bot, 'b', 'hopper', air), '');
    assert.strictEqual(placedInstead(bot, 'c', 'hopper', air), '');
});
