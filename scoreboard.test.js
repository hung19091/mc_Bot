const test = require('node:test');
const assert = require('node:assert');
const { readSidebar } = require('./scoreboard');

test('readSidebar 依畫面順序回傳每行文字並去掉顏色碼', () => {
    const bot = {
        scoreboard: {
            sidebar: {
                title: '§c> 玩家資料 <',
                // mineflayer 的 items 已由大到小排序
                items: [
                    { value: 7, displayName: { toString: () => '§c▲ §f任務 §e【地獄農場 IV】' } },
                    { value: 6, displayName: { toString: () => '目標: §b成熟收穫 螢光體 §f0 / 64' } },
                    { value: 3, displayName: { toString: () => '/qskip 跳過任務剩餘5次' } }
                ]
            }
        }
    };

    assert.deepStrictEqual(readSidebar(bot), {
        title: '> 玩家資料 <',
        lines: [
            { score: 7, text: '▲ 任務 【地獄農場 IV】' },
            { score: 6, text: '目標: 成熟收穫 螢光體 0 / 64' },
            { score: 3, text: '/qskip 跳過任務剩餘5次' }
        ]
    });
});

test('readSidebar 沒有側邊欄時回傳 null', () => {
    assert.strictEqual(readSidebar({ scoreboard: {} }), null);
    assert.strictEqual(readSidebar({}), null);
});
