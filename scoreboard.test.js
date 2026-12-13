const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { installSidebarTracker, readSidebar } = require('./scoreboard');

function createFakeBot() {
    return {
        _client: new EventEmitter(),
        registry: require('prismarine-registry')('1.20.4'),
        scoreboard: {},
        teamMap: {}
    };
}

test('readSidebar 讀得到 1.20.3+ 沒有 action 欄位的分數，依畫面順序回傳並去掉顏色碼', () => {
    const bot = createFakeBot();
    installSidebarTracker(bot);

    // 標題在 1.20.3+ 是 NBT 物件，mineflayer 存成物件
    bot.scoreboard.sidebar = { name: 'info', title: { type: 'string', value: '§c> 玩家資料 <' } };
    // 這行文字放在 team 前後綴裡（舊任務循環也是讀這裡）
    bot.teamMap['§7'] = { displayName: () => ({ toString: () => '§c▲ §f任務 §e【地獄農場 IV】' }) };

    bot._client.emit('scoreboard_score', { itemName: '§3', scoreName: 'info', value: 3 });
    bot._client.emit('scoreboard_score', { itemName: '§7', scoreName: 'info', value: 7 });
    bot._client.emit('scoreboard_score', {
        itemName: '§6', scoreName: 'info', value: 6,
        display_name: { type: 'string', value: '目標: §b成熟收穫 螢光體 §f0 / 64' }
    });
    bot._client.emit('scoreboard_score', { itemName: '§9', scoreName: 'info', value: 9 });
    bot._client.emit('reset_score', { entity_name: '§9', objective_name: 'info' });
    bot._client.emit('scoreboard_score', { itemName: '§1', scoreName: 'other', value: 1 });

    assert.deepStrictEqual(readSidebar(bot), {
        title: '> 玩家資料 <',
        lines: [
            { score: 7, text: '▲ 任務 【地獄農場 IV】' },
            { score: 6, text: '目標: 成熟收穫 螢光體 0 / 64' },
            // 沒有顯示名稱也沒有 team 的空白行，項目名稱只有顏色碼
            { score: 3, text: '' }
        ]
    });
});

test('readSidebar 沒有側邊欄或沒安裝追蹤時回傳 null', () => {
    const bot = createFakeBot();
    assert.strictEqual(readSidebar(bot), null);
    installSidebarTracker(bot);
    assert.strictEqual(readSidebar(bot), null);
});
