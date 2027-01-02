// 水源：認得名稱、全部蓋不蓋、比對現場、倒水的方向、空桶送回去的順序。
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const water = require('./waterBlock');
const { resolveBlockName, itemForBlock, isBuildable, displayName, genericInfo } = require('./blockNames');
const { resolveBuildBlocks } = require('./buildMode');
const wrongBlocks = require('./wrongBlocks');
require('../core/itemNames').setItemNames({});

const key = (p) => `${p.x},${p.y},${p.z}`;
const STONE = { name: 'stone', boundingBox: 'block' };
const waterAt = (level) => ({ name: 'water', boundingBox: 'empty', getProperties: () => ({ level }) });

function fakeBp(cells) {
    const blocks = new Map(cells.map((c) => [key(c.pos), { props: {}, ...c }]));
    return { blocks, counts: cells.reduce((m, c) => ({ ...m, [c.name]: (m[c.name] || 0) + 1 }), {}), min: new Vec3(0, 0, 0), max: new Vec3(10, 10, 10) };
}

function fakeBot(world, inventory = []) {
    const bot = {
        world, inv: inventory.map((it) => ({ ...it })), chats: [], tossed: [],
        entity: { position: new Vec3(3.5, 1, 0.5), yaw: 0, pitch: 0 },
        heldItem: null,
        inventory: { items: () => bot.inv.filter((it) => it.count > 0) },
        blockAt: (pos) => ({ name: 'air', boundingBox: 'empty', ...(world[key(pos)] || {}), position: pos }),
        equip: async (item) => { bot.heldItem = item; },
        lookAt: async (point) => { bot.lookedAt = point; },
        chat: (text) => bot.chats.push(text),
        tossStack: async (item) => { bot.tossed.push(item.count); item.count = 0; }
    };
    return bot;
}

test('水源：認得中文、材料是水桶、會蓋但不是通用規則', () => {
    assert.strictEqual(resolveBlockName('水源'), 'water');
    assert.strictEqual(resolveBlockName('水'), 'water');
    assert.strictEqual(itemForBlock('water'), 'water_bucket');
    assert.strictEqual(displayName('water'), '水源');
    assert.ok(isBuildable('water'));
    assert.strictEqual(genericInfo('water'), null);
});

test('全部蓋不含水源（要單獨指定），單獨指定才蓋', () => {
    const bp = fakeBp([{ pos: new Vec3(0, 0, 0), name: 'water' }, { pos: new Vec3(1, 0, 0), name: 'stone' }]);
    const all = resolveBuildBlocks(bp, { all: true });
    assert.deepStrictEqual(all.blocks, ['stone']);
    assert.strictEqual(all.water, 1);
    assert.deepStrictEqual(resolveBuildBlocks(bp, { block: 'water' }).blocks, ['water']);
});

test('bp check：水源寫「要單獨指定」；要水源、現場是流動的水算缺', () => {
    const bp = fakeBp([{ pos: new Vec3(0, 1, 0), name: 'water' }, { pos: new Vec3(1, 1, 0), name: 'water' }, { pos: new Vec3(2, 1, 0), name: 'water' }]);
    const bot = fakeBot({ '1,1,0': waterAt(2), '2,1,0': waterAt(0) });
    const { list } = wrongBlocks.surveyShortage(bot, bp);
    assert.deepStrictEqual(list.map((e) => [e.block, e.missing, e.wrong]), [['water', 2, 0]]);
    const origLog = console.log;
    console.log = () => { };
    try {
        assert.match(wrongBlocks.describeShortage({ list, unloaded: 0 })[0], /水源 2（要單獨指定 bp build 水源）/);
    } finally {
        console.log = origLog;
    }
});

test('比對現場：水源對了、空氣或流動的水旁邊有方塊可以倒、旁邊沒方塊、被佔住', () => {
    const bp = fakeBp([
        { pos: new Vec3(0, 1, 0), name: 'water' }, // 已經是水源
        { pos: new Vec3(2, 1, 0), name: 'water' }, // 流動的水、底下石頭 → 可以倒
        { pos: new Vec3(4, 5, 0), name: 'water' }, // 懸空 → 沒方塊可以點
        { pos: new Vec3(6, 1, 0), name: 'water' }  // 被石頭佔住
    ]);
    const bot = fakeBot({ '0,1,0': waterAt(0), '2,1,0': waterAt(5), '2,0,0': STONE, '6,1,0': STONE });
    const s = water.surveyWater(bot, bp);
    assert.deepStrictEqual([s.ok.length, s.placeable.length, s.noBase.length, s.blocked.length], [1, 1, 1, 1]);
});

test('倒水：拿水桶、對準底下方塊的頂面按右鍵，那格變成水源才算；身上沒水桶、旁邊沒方塊就不倒', async () => {
    const restore = { ...water.WATER_CONFIG };
    water.WATER_CONFIG.placeWaitMs = 30;
    try {
        const pos = new Vec3(3, 1, 0);
        const bot = fakeBot({ '3,0,0': STONE }, [{ name: 'water_bucket', count: 1 }]);
        bot.activateItem = async () => {
            assert.strictEqual(bot.heldItem.name, 'water_bucket');
            bot.world[key(pos)] = waterAt(0);
            bot.inv[0].name = 'bucket';
        };
        assert.deepStrictEqual(await water.placeWater(bot, { pos, name: 'water' }), { ok: true, method: 'bucket' });
        assert.deepStrictEqual([bot.lookedAt.x, bot.lookedAt.y, bot.lookedAt.z], [3.5, 1, 0.5]); // 底下石頭的頂面中心

        assert.match((await water.placeWater(bot, { pos: new Vec3(8, 1, 0), name: 'water' })).reason, /沒有水桶/);
        const floating = fakeBot({}, [{ name: 'water_bucket', count: 1 }]);
        assert.match((await water.placeWater(floating, { pos: new Vec3(8, 5, 0), name: 'water' })).reason, /不能隔空倒/);
        // 倒了沒變水源：說明點了哪裡、多遠
        const miss = fakeBot({ '3,0,0': STONE }, [{ name: 'water_bucket', count: 1 }]);
        miss.activateItem = async () => { };
        assert.match((await water.placeWater(miss, { pos, name: 'water' })).reason, /倒了但那格是 air（點 stone/);
    } finally {
        Object.assign(water.WATER_CONFIG, restore);
    }
});

test('空桶：先送地下倉儲佇列區／暫存區，放不完且回不了基地就傳送去丟；每一步都記 LOG、私訊結果', async () => {
    const sort = require('../sort/sortItems');
    const config = require('../../config');
    const saved = { putIntoQueue: sort.putIntoQueue, base: config.WARP_BASE_COMMAND, toss: config.TOSS_WARP_COMMAND, cfg: { ...water.WATER_CONFIG } };
    Object.assign(water.WATER_CONFIG, { warpWaitMs: 20, loadWaitMs: 0 });
    const origLog = console.log;
    const logs = [];
    console.log = (text) => logs.push(String(text));
    try {
        // 1. 佇列區放得下
        sort.putIntoQueue = async (bot, isActive, predicate) => {
            for (const it of bot.inventory.items().filter(predicate)) it.count = 0;
            return { ok: true, queue: 1, stash: 0 };
        };
        const replies = [];
        const bot = fakeBot({}, [{ name: 'bucket', count: 5 }, { name: 'stone', count: 3 }]);
        const r = await water.returnEmptyBuckets(bot, () => true, (t) => replies.push(t));
        assert.strictEqual(r.total, 5);
        assert.match(replies[0], /放進地下倉儲佇列區/);
        assert.deepStrictEqual(bot.chats, []); // 放完就不用回基地、不用丟
        assert.strictEqual(bot.inv[1].count, 3); // 別的東西不動

        // 2. 佇列區、暫存區都滿，回基地沒傳送到 → 去丟雜物的地方丟掉
        sort.putIntoQueue = async () => ({ ok: false, queue: 0, stash: 0, reason: '佇列區、暫存區放不下' });
        config.WARP_BASE_COMMAND = '/warp base';
        config.TOSS_WARP_COMMAND = '/warp toss';
        const full = fakeBot({}, [{ name: 'bucket', count: 4 }]);
        const replies2 = [];
        await water.returnEmptyBuckets(full, () => true, (t) => replies2.push(t));
        assert.deepStrictEqual(full.chats, ['/warp base', '/warp toss']);
        assert.deepStrictEqual(full.tossed, [4]);
        assert.match(replies2[0], /放不下.*丟掉 4 個/);
        assert.ok(logs.some((l) => l.startsWith('🪣 [建築][空桶]') && l.includes('丟掉 4 個')));
    } finally {
        console.log = origLog;
        sort.putIntoQueue = saved.putIntoQueue;
        config.WARP_BASE_COMMAND = saved.base;
        config.TOSS_WARP_COMMAND = saved.toss;
        Object.assign(water.WATER_CONFIG, saved.cfg);
    }
});
