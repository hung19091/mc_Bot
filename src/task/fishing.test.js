const test = require('node:test');
const assert = require('node:assert');
const { castOnce, FISHING_CONFIG } = require('./fishing');

function createBot(fish) {
    return {
        heldItem: { name: 'fishing_rod' },
        entities: { 7: { name: 'fishing_bobber' } },
        reeled: 0,
        activateItem() { this.reeled += 1; },
        fish
    };
}

test('castOnce：魚上鉤回傳 true', async () => {
    const bot = createBot(() => Promise.resolve());
    assert.strictEqual(await castOnce(bot, () => true), true);
    assert.strictEqual(bot.reeled, 0);
});

test('castOnce：太久沒動靜就收竿，回傳 false', async () => {
    const original = FISHING_CONFIG.castTimeoutMs;
    FISHING_CONFIG.castTimeoutMs = 20;
    try {
        let cancel;
        const bot = createBot(() => new Promise((resolve, reject) => { cancel = reject; }));
        assert.strictEqual(await castOnce(bot, () => true), false);
        assert.strictEqual(bot.reeled, 1);
        cancel(new Error('Fishing cancelled')); // 收竿後 bot.fish() 失敗，不能變成未處理的錯誤
    } finally {
        FISHING_CONFIG.castTimeoutMs = original;
    }
});
