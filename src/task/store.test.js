const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const config = require('../../config');
const sorter = require('../sort/sortItems');
const { storeAtBase } = require('./store');
const { HOME_CONFIG } = require('./home');

test('storeAtBase：分類倉儲做完就回家（基地），接任務從家裡開始', async () => {
    const saved = { sortEnabled: sorter.sortEnabled, sortInventory: sorter.sortInventory, settle: HOME_CONFIG.settleMs };
    sorter.sortEnabled = () => true;
    sorter.sortInventory = async () => ({ ok: true });
    HOME_CONFIG.settleMs = 0;
    try {
        const bot = new EventEmitter();
        bot.entity = { position: new Vec3(-1990, 26, 4585) };
        bot.chats = [];
        bot.chat = (text) => {
            bot.chats.push(text);
            setTimeout(() => bot.emit('messagestr', '[系統] 已抵達 公共傳送點', 'system'), 5);
        };
        assert.strictEqual(await storeAtBase(bot, () => true), true);
        assert.deepStrictEqual(bot.chats, [config.TASK_HOME_COMMAND || config.WARP_BASE_COMMAND]);
    } finally {
        sorter.sortEnabled = saved.sortEnabled;
        sorter.sortInventory = saved.sortInventory;
        HOME_CONFIG.settleMs = saved.settle;
    }
});
