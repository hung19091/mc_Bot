const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const signChest = require('../mining/signChest');
const make = require('./makeItem');

Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });
Object.assign(signChest.SIGN_CHEST_CONFIG, { afterOpenWaitMs: 0 });
Object.assign(make.MAKE_TIMING, { actionPauseMs: 0, teleportWaitMs: 1, tableSettleMs: 0 });

const TYPES = { stone: 1, redstone: 2, stick: 3, redstone_torch: 4, repeater: 5, crafting_table: 6, cooked_beef: 7 };
const SETTINGS = { STATION_SIGN: '合成區', STATION_COMMANDS: [{ cmd: '/warp HIRO_QQX_2', wait: 0 }, { cmd: '/homes CRAFT', wait: 0 }], OUTPUT_SIGN: '成品', MATERIAL_SIGNS: { stone: '石頭', redstone: '紅石', stick: '木棒' }, ROUND_MAX: 128 };
const REPEATER = make.findRecipe('中繼器');

/** 背包和箱子都用 { 物品: 數量 } 表示；背包空格照每種物品佔幾疊算（36 格）。 */
function createStation({ bag = {}, chests = {}, atStation = true, placedTable = false } = {}) {
    const keywords = ['石頭', '紅石', '木棒', '成品'];
    const areaSign = new Vec3(20, 65, 3); // 「HIRO_NAGA 合成區」：單獨一塊，沒貼箱子
    const box = {};
    keywords.forEach((k) => { box[k] = { ...(chests[k] || {}) }; });
    const signPos = keywords.map((_, i) => new Vec3(i * 2, 65, 3));
    const chestPos = signPos.map((p) => p.offset(0, -1, 0));
    const list = (counts) => Object.entries(counts).filter(([, c]) => c > 0).map(([name, count]) => ({ name, type: TYPES[name], count }));
    const move = (from, to, type, count) => {
        const name = Object.keys(TYPES).find((n) => TYPES[n] === type);
        const n = Math.min(count, from[name] || 0);
        from[name] -= n;
        to[name] = (to[name] || 0) + n;
    };
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 50 }], blocksByName: { crafting_table: { id: 60 } } },
        findBlock: ({ matching }) => (placedTable && matching === 60 ? { name: 'crafting_table', position: new Vec3(4, 64, 1) } : null),
        entity: { position: new Vec3(3, 64, 0) },
        inventory: {
            items: () => list(bag),
            emptySlotCount: () => 36 - Object.values(bag).reduce((sum, c) => sum + Math.ceil(c / 64), 0)
        },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        chats: [],
        chat(text) {
            this.chats.push(text);
            if (text === '/homes CRAFT') atStation = true; // 傳送到合成區就看得到告示牌
        },
        findBlocks: () => (atStation ? [...signPos, areaSign] : []),
        blockAt(pos) {
            const s = signPos.findIndex((p) => p.equals(pos));
            if (s >= 0) return { name: 'oak_sign', position: pos, getSignText: () => [keywords[s]] }; // 箱子上的告示牌只寫材料名稱
            if (pos.equals(areaSign)) return { name: 'oak_sign', position: pos, getSignText: () => ['HIRO_NAGA', '合成區'] };
            const c = chestPos.findIndex((p) => p.equals(pos));
            if (c >= 0) return { name: 'chest', position: pos, keyword: keywords[c] };
            return { name: 'air', position: pos };
        },
        clearControlStates() { },
        async openChest(block) {
            const contents = box[block.keyword];
            return {
                containerItems: () => list(contents),
                async withdraw(type, meta, count) { move(contents, bag, type, count); },
                async deposit(type, meta, count) { move(bag, contents, type, count); },
                close() { }
            };
        }
    };
    // 假的合成：材料剛好用完（跟真的一批批合成一樣，能做多少做多少）
    const craftCalls = [];
    make.deps.craftAll = async (b, item, options = {}) => {
        craftCalls.push({ item, options });
        if (item === 'redstone_torch') {
            const n = Math.min(bag.stick || 0, bag.redstone || 0);
            bag.stick -= n; bag.redstone -= n;
            bag.redstone_torch = (bag.redstone_torch || 0) + n;
            return n;
        }
        if (!(options.tableAvailable ? options.tableAvailable(b) : bag.crafting_table)) return 0;
        const n = Math.min(Math.floor((bag.redstone_torch || 0) / 2), bag.redstone || 0, Math.floor((bag.stone || 0) / 3));
        bag.redstone_torch -= 2 * n; bag.redstone -= n; bag.stone -= 3 * n;
        bag.repeater = (bag.repeater || 0) + n;
        return n;
    };
    make.deps.getLastCraftFailure = () => null;
    return { bot, bag, box, craftCalls };
}

test('parseMakeArgs：物品別名、數量、不寫數量做到材料用完、錯的回用法', () => {
    assert.strictEqual(make.parseMakeArgs('中繼器 256').count, 256);
    assert.strictEqual(make.parseMakeArgs('repeater').count, Infinity);
    assert.strictEqual(make.parseMakeArgs('紅石中繼器 全部').recipe.made, 'repeater');
    assert.match(make.parseMakeArgs('').error, /用法：make 物品/);
    assert.match(make.parseMakeArgs('鑽石劍 1').error, /不會做「鑽石劍」/);
    assert.match(make.parseMakeArgs('中繼器 -3').error, /正整數/);
});

test('shortfall：64 個要石頭 192、木棒 128、紅石 192；身上的火把和材料扣掉', () => {
    const { bot } = createStation();
    assert.deepStrictEqual(make.shortfall(bot, REPEATER, 64), { stone: 192, stick: 128, redstone: 192 });
    const more = createStation({ bag: { redstone_torch: 10, stone: 200, stick: 200 } });
    assert.deepStrictEqual(make.shortfall(more.bot, REPEATER, 64), { stone: -8, stick: -82, redstone: 182 });
});

test('fitBySpace：背包空的一輪做 128 個；空格少就少做', () => {
    assert.strictEqual(make.fitBySpace(createStation().bot, REPEATER, 128), 128);
    const crowded = createStation({ bag: Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`junk${i}`, 64])) });
    const n = make.fitBySpace(crowded.bot, REPEATER, 128);
    assert.ok(n > 0 && n < 128, `做 ${n} 個`);
    const full = createStation({ bag: Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`junk${i}`, 64])) });
    assert.strictEqual(make.fitBySpace(full.bot, REPEATER, 128), 0);
});

test('makeRound：拿剛好的材料和工作台 → 火把 → 中繼器 → 放進成品箱；多的木棒先放回去', async () => {
    const { bot, bag, box } = createStation({
        bag: { stick: 300 },
        chests: { 石頭: { stone: 1000 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000, crafting_table: 1 } }
    });
    const result = await make.makeRound(bot, REPEATER, 100, SETTINGS, () => true);
    assert.deepStrictEqual(result, { made: 100, stop: undefined });
    assert.strictEqual(box.成品.repeater, 100);
    assert.strictEqual(bag.repeater, 0);
    assert.strictEqual(bag.stone, 0);
    assert.strictEqual(bag.redstone, 0); // 剛好用完：沒有被多做的火把吃掉
    assert.strictEqual(bag.stick, 0);
    assert.strictEqual(bag.crafting_table, 1);
    assert.strictEqual(box.木棒.stick, 1000 + 100); // 身上 300 根只要 200，多的放回去
    assert.strictEqual(box.木棒.crafting_table, 0); // 材料都夠也會去找工作台
});

test('makeRound：石頭不夠就照拿到的量少做，多拿的木棒放回去，回報材料用完', async () => {
    const { bot, bag, box } = createStation({
        bag: { crafting_table: 1 },
        chests: { 石頭: { stone: 30 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000 } }
    });
    const result = await make.makeRound(bot, REPEATER, 64, SETTINGS, () => true);
    assert.strictEqual(result.made, 10);
    assert.match(result.stop, /材料用完了：stone/);
    assert.strictEqual(box.成品.repeater, 10);
    assert.strictEqual(bag.stick, 0);
    assert.strictEqual(box.木棒.stick, 1000 - 20);
});

test('makeRound：沒有工作台、背包太滿、找不到合成站，都說明原因', async () => {
    const noTable = createStation({ chests: { 石頭: { stone: 300 }, 紅石: { redstone: 300 }, 木棒: { stick: 300 } } });
    assert.match((await make.makeRound(noTable.bot, REPEATER, 10, SETTINGS, () => true)).stop, /沒有工作台/);
    const full = createStation({ bag: Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`junk${i}`, 64])) });
    assert.match((await make.makeRound(full.bot, REPEATER, 10, SETTINGS, () => true)).stop, /背包太滿/);
});

test('startMake：做到數量為止、材料還回去、回報；沒寫數量做到材料用完也算完成', async () => {
    const { bot, bag, box } = createStation({
        chests: { 石頭: { stone: 1000 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000, crafting_table: 1 } }
    });
    const replies = [];
    let resumed = false;
    make.startMake(bot, REPEATER, 200, (t) => replies.push(t), { onDone: () => { resumed = true; } });
    assert.strictEqual(make.isMakeRunning(), true);
    for (let i = 0; i < 200 && make.isMakeRunning(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(box.成品.repeater, 200);
    assert.match(replies[0], /✅ 做好了：200 個紅石中繼器/);
    assert.strictEqual(resumed, true);
    assert.strictEqual(bag.stone || 0, 0);

    const small = createStation({
        bag: { crafting_table: 1 },
        chests: { 石頭: { stone: 90 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000 } }
    });
    const out = [];
    make.startMake(small.bot, REPEATER, Infinity, (t) => out.push(t));
    for (let i = 0; i < 200 && make.isMakeRunning(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(small.box.成品.repeater, 30);
    assert.match(out[0], /✅ 做好了：30 個.*材料用完了/);
    assert.strictEqual(small.bag.redstone || 0, 0); // 剩的紅石放回去了
});

test('startMake：stop 停下來就不回報完成', async () => {
    const { bot } = createStation({ chests: { 石頭: { stone: 1000 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000, crafting_table: 1 } } });
    const replies = [];
    make.startMake(bot, REPEATER, 1000, (t) => replies.push(t));
    assert.strictEqual(make.stopMake(), true);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(replies, []);
    assert.strictEqual(make.isMakeRunning(), false);
});

test('goToStation：附近有合成區告示牌就開工；沒有就依序 /warp HIRO_QQX_2、/homes CRAFT 再看一次', async () => {
    const here = createStation();
    assert.deepStrictEqual(await make.goToStation(here.bot, SETTINGS, () => true), { ok: true });
    assert.deepStrictEqual(here.bot.chats, []);
    const away = createStation({ atStation: false });
    assert.deepStrictEqual(await make.goToStation(away.bot, SETTINGS, () => true), { ok: true });
    assert.deepStrictEqual(away.bot.chats, ['/warp HIRO_QQX_2', '/homes CRAFT']);
    const lost = createStation({ atStation: false });
    const result = await make.goToStation(lost.bot, { ...SETTINGS, STATION_COMMANDS: [{ cmd: '/warp HIRO_QQX_2', wait: 0 }] }, () => true);
    assert.match(result.reason, /還是看不到「HIRO_NAGA 合成區」告示牌/);
});

test('makeRound：合成區放了工作台就直接點它，不從材料箱拿工作台', async () => {
    const { bot, bag, box, craftCalls } = createStation({
        placedTable: true,
        chests: { 石頭: { stone: 1000 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000, crafting_table: 1 } }
    });
    const result = await make.makeRound(bot, REPEATER, 64, SETTINGS, () => true);
    assert.strictEqual(result.made, 64);
    assert.strictEqual(bag.crafting_table || 0, 0);
    assert.strictEqual(box.木棒.crafting_table, 1);
    const repeater = craftCalls.find((c) => c.item === 'repeater');
    assert.strictEqual(typeof repeater.options.openTable, 'function');
    assert.strictEqual(repeater.options.tableAvailable(), true);
});

test('openStationTable：右鍵點工作台，打開工作台視窗才算；太遠先走過去', async () => {
    const table = { name: 'crafting_table', position: new Vec3(10, 64, 0) };
    let walked = false;
    const bot = {
        entity: { position: new Vec3(0, 64, 0) },
        currentWindow: null,
        pathfinder: { goto: async () => { walked = true; }, setGoal() { } },
        clearControlStates() { },
        async openBlock(block) { assert.strictEqual(block, table); this.currentWindow = { type: 'minecraft:crafting', inventoryStart: 10 }; return this.currentWindow; },
        closeWindow() { this.currentWindow = null; }
    };
    assert.strictEqual((await make.openStationTable(bot, table)).type, 'minecraft:crafting');
    assert.strictEqual(walked, true);
    bot.currentWindow = null;
    bot.openBlock = async function () { this.currentWindow = { type: 'minecraft:generic_9x3', inventoryStart: 27 }; };
    assert.strictEqual(await make.openStationTable(bot, table), null);
    assert.strictEqual(bot.currentWindow, null); // 不是工作台就關掉
});
