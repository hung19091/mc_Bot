const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const signChest = require('../mining/signChest');
const make = require('./makeItem');
const { setItemNames } = require('../core/itemNames');

// 中文名稱固定一份，不讀電腦上的遊戲檔
setItemNames({ stone: '石頭', redstone: '紅石粉', stick: '木棒', oak_planks: '橡木材', spruce_planks: '杉木材', chest: '儲物箱', oak_log: '橡木原木', repeater: '紅石中繼器', stone_bricks: '石磚', stone_brick_stairs: '石磚樓梯' });

Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });
Object.assign(signChest.SIGN_CHEST_CONFIG, { afterOpenWaitMs: 0 });
Object.assign(make.MAKE_TIMING, { actionPauseMs: 0, teleportWaitMs: 1, tableSettleMs: 0 });

const TYPES = { stone: 1, redstone: 2, stick: 3, redstone_torch: 4, repeater: 5, crafting_table: 6, cooked_beef: 7, cobblestone: 8, string: 9, bow: 10, dispenser: 11 };
const slotsOf = (name, c) => (name === 'bow' ? c : Math.ceil(c / 64)); // 弓不能疊，一把一格
const SETTINGS = { STATION_SIGN: '合成區', STATION_COMMANDS: [{ cmd: '/warp HIRO_QQX_2', wait: 0 }, { cmd: '/homes CRAFT', wait: 0 }], OUTPUT_SIGN: '成品', MATERIAL_SIGNS: { stone: '石頭', redstone: '紅石', stick: '木棒', cobblestone: '鵝卵石', string: '線' }, ROUND_MAX: 128 };
const REPEATER = make.findRecipe('中繼器');
const DISPENSER = make.findRecipe('發射器');

/** 背包和箱子都用 { 物品: 數量 } 表示；背包空格照每種物品佔幾疊算（36 格）。 */
function createStation({ bag = {}, chests = {}, atStation = true, placedTable = false } = {}) {
    const keywords = ['石頭', '紅石', '木棒', '成品', '鵝卵石', '線'];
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
            emptySlotCount: () => 36 - Object.entries(bag).reduce((sum, [name, c]) => sum + slotsOf(name, c), 0)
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
        if (item === 'bow') {
            const n = Math.min(Math.floor((bag.stick || 0) / 3), Math.floor((bag.string || 0) / 3));
            bag.stick -= 3 * n; bag.string -= 3 * n;
            bag.bow = (bag.bow || 0) + n;
            return n;
        }
        if (item === 'dispenser') {
            const n = Math.min(bag.bow || 0, bag.redstone || 0, Math.floor((bag.cobblestone || 0) / 7));
            bag.bow -= n; bag.redstone -= n; bag.cobblestone -= 7 * n;
            bag.dispenser = (bag.dispenser || 0) + n;
            return n;
        }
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

test('發射器：parseMakeArgs 認得；fitBySpace 把弓一把一格算進去，空背包一輪也只做二十幾個', () => {
    assert.strictEqual(make.parseMakeArgs('發射器 64').recipe.made, 'dispenser');
    assert.strictEqual(make.parseMakeArgs('dispenser').recipe, DISPENSER);
    assert.deepStrictEqual(DISPENSER.plan(10, { bow: 4 }), { cobblestone: 70, redstone: 10, stick: 18, string: 18 });
    const n = make.fitBySpace(createStation().bot, DISPENSER, 128);
    // 鵝卵石 7n、紅石 n、木棒和線各 3n 的疊數 + n 把弓 + 成品 1 + 預留 2 ≤ 36
    assert.ok(n >= 16 && n <= 26, `做 ${n} 個`);
    const bows = n; const slots = Math.ceil(7 * n / 64) + Math.ceil(n / 64) + 2 * Math.ceil(3 * n / 64) + bows + 1 + 2;
    assert.ok(slots <= 36, `用 ${slots} 格`);
    // 身上已經有弓：少做弓、少拿木棒和線
    assert.ok(make.fitBySpace(createStation({ bag: { bow: 10 } }).bot, DISPENSER, 128) > 0);
});

test('makeRound 發射器：拿鵝卵石、紅石、木棒、線 → 先做弓 → 做發射器 → 放進成品箱，材料剛好用完', async () => {
    const { bot, bag, box, craftCalls } = createStation({
        chests: { 鵝卵石: { cobblestone: 1000 }, 紅石: { redstone: 1000 }, 木棒: { stick: 1000, crafting_table: 1 }, 線: { string: 1000 } }
    });
    const result = await make.makeRound(bot, DISPENSER, 10, SETTINGS, () => true);
    assert.deepStrictEqual(result, { made: 10, stop: undefined });
    assert.strictEqual(box.成品.dispenser, 10);
    assert.deepStrictEqual(craftCalls.map((c) => c.item), ['bow', 'dispenser']);
    for (const name of ['cobblestone', 'redstone', 'stick', 'string', 'bow']) assert.strictEqual(bag[name] || 0, 0, name);
    assert.strictEqual(box.線.string, 1000 - 30);
    assert.strictEqual(box.鵝卵石.cobblestone, 1000 - 70);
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
    assert.match(result.stop, /材料用完了：石頭/);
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

// ---- 合成任意物品（照遊戲配方） ----
const REGISTRY_ITEMS = ['stone', 'redstone', 'stick', 'redstone_torch', 'repeater', 'crafting_table', 'oak_planks', 'spruce_planks', 'chest', 'oak_log', 'stone_bricks', 'stone_brick_stairs', 'diamond_pickaxe'];
const REGISTRY = {
    itemsByName: Object.fromEntries(REGISTRY_ITEMS.map((name, i) => [name, { id: 100 + i, name, stackSize: name === 'diamond_pickaxe' ? 1 : 64 }])),
    items: Object.fromEntries(REGISTRY_ITEMS.map((name, i) => [100 + i, { id: 100 + i, name }]))
};
const idOf = (name) => REGISTRY.itemsByName[name].id;
// 儲物箱：8 木材（橡木或杉木兩種做法），要工作台
const CHEST_RECIPES = ['oak_planks', 'spruce_planks'].map((planks) => ({ requiresTable: true, result: { count: 1 }, delta: [{ id: idOf(planks), count: -8 }, { id: idOf('chest'), count: 1 }] }));

/** 合成區：每個箱子的告示牌寫物品名稱，箱子內容 { 物品: 數量 }。 */
function createGenericStation({ signs, bag = {}, placedTable = true }) {
    const box = {};
    const signPos = signs.map((_, i) => new Vec3(i * 2, 65, 3));
    signs.forEach(([text, contents]) => { box[text] = { ...contents }; });
    const list = (counts) => Object.entries(counts).filter(([, c]) => c > 0).map(([name, count]) => ({ name, type: idOf(name) || 0, count }));
    const move = (from, to, type, count) => {
        const name = REGISTRY.items[type].name;
        const n = Math.min(count, from[name] || 0);
        from[name] -= n;
        to[name] = (to[name] || 0) + n;
    };
    const bot = {
        registry: { ...REGISTRY, blocksArray: [{ name: 'oak_sign', id: 50 }], blocksByName: { crafting_table: { id: 60 } } },
        findBlock: () => (placedTable ? { name: 'crafting_table', position: new Vec3(4, 64, 1) } : null),
        entity: { position: new Vec3(3, 64, 0) },
        inventory: { items: () => list(bag), emptySlotCount: () => 36 - Object.values(bag).reduce((sum, c) => sum + Math.ceil(c / 64), 0) },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        chats: [],
        chat(text) { this.chats.push(text); },
        recipesAll: (id) => (id === idOf('chest') ? CHEST_RECIPES : []),
        findBlocks: () => [...signPos, new Vec3(30, 65, 3)],
        blockAt(pos) {
            const i = signPos.findIndex((p) => p.equals(pos));
            if (i >= 0) return { name: 'oak_sign', position: pos, getSignText: () => [signs[i][0]] };
            if (pos.equals(new Vec3(30, 65, 3))) return { name: 'oak_sign', position: pos, getSignText: () => ['HIRO_NAGA', '合成區'] };
            const c = signPos.findIndex((p) => p.offset(0, -1, 0).equals(pos));
            if (c >= 0) return { name: 'chest', position: pos, key: signs[c][0] };
            return { name: 'air', position: pos };
        },
        clearControlStates() { },
        async openChest(block) {
            const contents = box[block.key];
            return {
                containerItems: () => list(contents),
                async withdraw(type, meta, count) { move(contents, bag, type, count); },
                async deposit(type, meta, count) { move(bag, contents, type, count); },
                close() { }
            };
        }
    };
    make.deps.craftAll = async (b, item, options = {}) => {
        if (item !== 'chest' || !options.tableAvailable) return 0;
        for (const planks of ['oak_planks', 'spruce_planks']) {
            const n = Math.floor((bag[planks] || 0) / 8);
            if (n > 0) { bag[planks] -= 8 * n; bag.chest = (bag.chest || 0) + n; return n; }
        }
        return 0;
    };
    return { bot, bag, box };
}

test('parseMakeArgs：中文全名、英文 ID、模糊名稱（好幾種就列出來）', () => {
    assert.deepStrictEqual(make.parseMakeArgs('儲物箱 64', REGISTRY), { recipe: { generic: true, item: 'chest', label: '儲物箱' }, count: 64 });
    assert.strictEqual(make.parseMakeArgs('chest', REGISTRY).count, Infinity);
    assert.strictEqual(make.parseMakeArgs('minecraft:oak_planks 10', REGISTRY).recipe.item, 'oak_planks');
    assert.strictEqual(make.parseMakeArgs('紅石中繼器 5', REGISTRY).recipe.made, 'repeater'); // 中繼器還是用專用配方
    assert.strictEqual(make.parseMakeArgs('石磚', REGISTRY).recipe.item, 'stone_bricks'); // 中文全名完全一樣就是它
    assert.match(make.parseMakeArgs('石', REGISTRY).error, /好幾種，請打完整名稱：石頭（stone）、石磚（stone_bricks）/);
    assert.match(make.parseMakeArgs('不存在的東西', REGISTRY).error, /認不得/);
});

test('照遊戲配方：掃描告示牌找到杉木材箱子就用杉木材做儲物箱，放進成品箱', async () => {
    const { bot, bag, box } = createGenericStation({
        signs: [['杉木材', { spruce_planks: 200 }], ['石頭', { stone: 64 }], ['成品', {}]]
    });
    const replies = [];
    make.startMake(bot, make.parseMakeArgs('儲物箱 20', REGISTRY).recipe, 20, (t) => replies.push(t));
    for (let i = 0; i < 200 && make.isMakeRunning(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.match(replies[0], /✅ 做好了：20 個儲物箱/);
    assert.strictEqual(box.成品.chest, 20);
    assert.strictEqual(box.杉木材.spruce_planks, 200 - 160);
    assert.strictEqual(bag.spruce_planks || 0, 0);
});

test('照遊戲配方：材料不對就回覆要什麼、缺什麼、合成區現在有什麼，不開工', async () => {
    const { bot, box } = createGenericStation({ signs: [['石頭', { stone: 64 }], ['木棒', { stick: 64 }], ['成品', {}]] });
    const replies = [];
    make.startMake(bot, make.parseMakeArgs('chest 5', REGISTRY).recipe, 5, (t) => replies.push(t));
    for (let i = 0; i < 200 && make.isMakeRunning(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.match(replies[0], /^❌ 材料不對：儲物箱每次合成要 橡木材×8，做出 1 個（共有 2 種做法/);
    assert.match(replies[0], /合成區缺：橡木材（oak_planks）/);
    assert.match(replies[0], /現在合成區有：石頭、木棒/);
    assert.strictEqual(box.成品.chest, undefined);
});

test('照遊戲配方：沒有配方的物品直接說不能合成', () => {
    const { bot } = createGenericStation({ signs: [['成品', {}]] });
    const result = make.prepareGeneric(bot, { generic: true, item: 'stone', label: '石頭' }, make.settings());
    assert.match(result.stop, /石頭（stone）沒有合成配方/);
});
