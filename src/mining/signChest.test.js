const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');

const { SIGN_OWNER } = require('../../config');
const { findSignChest, SIGN_CHEST_CONFIG } = require('./signChest');

// 照 mineflayer 的 findBlocks：一區一區往外找，找到 count 塊就停（近的區先找）
function botWithSigns(signsInSearchOrder, chestAt) {
    const signs = new Map(signsInSearchOrder.map(([pos, text]) => [pos.toString(), text]));
    return {
        entity: { position: new Vec3(-2001, 36, 4576) },
        registry: { blocksArray: [{ name: 'oak_wall_sign', id: 1 }, { name: 'chest', id: 2 }] },
        findBlocks: ({ count }) => signsInSearchOrder.slice(0, count).map(([pos]) => pos),
        blockAt: (pos) => {
            if (signs.has(pos.toString())) return { name: 'oak_wall_sign', position: pos, signText: signs.get(pos.toString()) };
            if (pos.equals(chestAt)) return { name: 'chest', position: pos };
            return { name: 'air', position: pos };
        }
    };
}

test('findSignChest：正下方倉儲區告示牌很多，也找得到斜對角那區的飼料箱（實測卡了 8 小時）', () => {
    const storage = [];
    for (let i = 0; i < 100; i += 1) storage.push([new Vec3(-2002 - (i % 16), 27, 4580 + Math.floor(i / 16)), `${SIGN_OWNER} 小麥 / wheat / 自動分類`]);
    const feedSign = new Vec3(-2000, 36, 4575);
    const bot = botWithSigns([...storage, [feedSign, `${SIGN_OWNER} 釣竿飼料區`]], new Vec3(-2000, 36, 4574));
    assert.ok(SIGN_CHEST_CONFIG.signSearchCount >= 300);
    const { chest, reason } = findSignChest(bot, '釣竿飼料區');
    assert.ok(chest, reason);
    assert.deepStrictEqual(chest.position, new Vec3(-2000, 36, 4574));
});
