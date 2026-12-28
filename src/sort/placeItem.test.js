const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const sorter = require('./sortItems');

/** 假 BOT：手上已經拿著箱子；placeBlock 照 results 一次一次回應（'ok'、'refused'、'late'＝丟錯但其實放下去了）。 */
function fakeBot(results) {
    const bot = new EventEmitter();
    const chest = { name: 'chest', type: 1, count: 2, slot: 36 };
    const placed = new Set();
    Object.assign(bot, {
        heldItem: chest,
        entity: { position: new Vec3(0.5, 26, 1.5) },
        inventory: { items: () => [chest] },
        registry: { itemsByName: {} },
        setControlState() {},
        calls: 0,
        blockAt: (p) => ({ name: placed.has(p.toString()) ? 'chest' : 'air', position: p }),
        async placeBlock(ref, face) {
            const result = results[bot.calls++];
            const target = ref.position.plus(face);
            if (result === 'ok' || result === 'late') placed.add(target.toString());
            if (result !== 'ok') throw new Error(result === 'late' ? 'did not fire within timeout' : 'Server refused to place chest');
        }
    });
    return { bot, chest };
}

const ref = { position: new Vec3(0, 25, 0) };
const UP = new Vec3(0, 1, 0);

test('placeItem：剛瞬移完伺服器拒絕放箱子 → 等一下、走回原本站的地方再放，第二次成功', async () => {
    const saved = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { placeRetryWaitMs: 20, placeSettleMs: 0 });
    try {
        const { bot, chest } = fakeBot(['refused', 'ok']);
        const walks = [];
        await sorter.placeItem(bot, chest, ref, UP, { walk: async (pos) => walks.push(pos.toString()) });
        assert.strictEqual(bot.calls, 2);
        assert.deepStrictEqual(walks, [new Vec3(0, 26, 1).toString()]);
    } finally {
        Object.assign(sorter.SORT_TIMING, saved);
    }
});

test('placeItem：伺服器沒回應但其實放下去了就不重放；一直失敗試 3 次才丟錯', async () => {
    const saved = { ...sorter.SORT_TIMING };
    Object.assign(sorter.SORT_TIMING, { placeRetryWaitMs: 20, placeSettleMs: 0 });
    try {
        const late = fakeBot(['late']);
        await sorter.placeItem(late.bot, late.chest, ref, UP);
        assert.strictEqual(late.bot.calls, 1);

        const bad = fakeBot(['refused', 'refused', 'refused', 'ok']);
        await assert.rejects(sorter.placeItem(bad.bot, bad.chest, ref, UP), /refused/);
        assert.strictEqual(bad.bot.calls, 3);
    } finally {
        Object.assign(sorter.SORT_TIMING, saved);
    }
});
