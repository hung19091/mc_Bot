const test = require('node:test');
const assert = require('node:assert/strict');
const { withSafeMovements } = require('./safeWalk');

test('withSafeMovements：執行中不挖、不墊、不疊柱子，結束（含出錯）換回原本的設定', async () => {
    const movements = { canDig: true, allow1by1towers: true, scafoldingBlocks: [1, 2], allowSprinting: false };
    const bot = { pathfinder: { movements } };
    let during = null;
    const result = await withSafeMovements(bot, async (m) => { during = { ...m }; return 'ok'; });
    assert.equal(result, 'ok');
    assert.deepEqual({ canDig: during.canDig, allow1by1towers: during.allow1by1towers, scafoldingBlocks: during.scafoldingBlocks }, { canDig: false, allow1by1towers: false, scafoldingBlocks: [] });
    assert.deepEqual(movements, { canDig: true, allow1by1towers: true, scafoldingBlocks: [1, 2], allowSprinting: false });
    await assert.rejects(withSafeMovements(bot, async () => { throw new Error('走路逾時'); }), /走路逾時/);
    assert.equal(movements.canDig, true);
});

test('withSafeMovements：沒有 pathfinder 也照樣執行', async () => {
    assert.equal(await withSafeMovements({}, async () => 1), 1);
});
