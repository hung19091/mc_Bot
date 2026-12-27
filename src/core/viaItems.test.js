const test = require('node:test');
const assert = require('node:assert/strict');
const { viaOriginal, isViaItem, viaLabel } = require('./viaItems');

test('viaOriginal：伺服器換過的新物品（自訂名稱「1.21.4 Open Eyeblossom」）認得出來；一般物品、玩家自己取的名字不算', () => {
    const json = { name: 'torchflower', customName: JSON.stringify({ text: '', extra: [{ text: '1.21.4 Open Eyeblossom', italic: false }] }) };
    assert.deepStrictEqual(viaOriginal(json), { version: '1.21.4', name: 'Open Eyeblossom' });
    assert.deepStrictEqual(viaOriginal({ name: 'torchflower', customName: '§f1.21.2 Pale Oak Log' }), { version: '1.21.2', name: 'Pale Oak Log' });
    assert.strictEqual(viaOriginal({ name: 'torchflower' }), null);
    assert.strictEqual(viaOriginal({ name: 'diamond_sword', customName: '{"text":"神劍"}' }), null);
    assert.strictEqual(isViaItem(json), true);
    assert.strictEqual(viaLabel(json), 'Open Eyeblossom（1.21.4 新物品，BOT 看成 torchflower）');
});
