const test = require('node:test');
const assert = require('node:assert');

test('countForTask：照任務還差多少拿，扣掉身上的，補成整組', () => {
    const { countForTask } = require('./steps');
    const bot = (owned) => ({ inventory: { items: () => (owned ? [{ name: 'cobblestone', count: owned }] : []) } });
    const info = { progress: 0, total: 256 };
    assert.strictEqual(countForTask(bot(0), ['cobblestone'], info), 256);
    assert.strictEqual(countForTask(bot(30), ['cobblestone'], info), 256);          // 還差 226 → 補成 4 組
    assert.strictEqual(countForTask(bot(0), ['cobblestone'], { progress: 200, total: 256 }), 64);
    assert.strictEqual(countForTask(bot(300), ['cobblestone'], info), 0);          // 身上已經夠了
    assert.throws(() => countForTask(bot(0), ['cobblestone'], null), /讀不到側邊欄/);
});
