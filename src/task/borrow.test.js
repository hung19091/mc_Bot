const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const signChest = require('../mining/signChest');
const borrow = require('./borrow');
const { takeFromChest, returnToChests } = borrow;
const { GIVE_UP_EVENT } = require('./craftCycle');

Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });
// 預設當成沒設定分類倉儲：測試不能讀到這台電腦真的 storage-map.json（要測倉庫的各自換掉）
borrow.deps.storedNames = () => null;
borrow.deps.recipeMaterials = () => null;

const CHEST_POS = new Vec3(3, 64, 0);
const SIGN_POS = new Vec3(3, 65, 0); // 箱子上面的告示牌

function createBot({ inventory = [], chestItems = [], signText = ['HIRO_NAGA', '釣竿飼料區'] } = {}) {
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 5 }] },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        findBlocks: () => [SIGN_POS],
        blockAt(pos) {
            if (pos.equals(CHEST_POS)) return { name: 'chest', position: CHEST_POS };
            if (pos.equals(SIGN_POS)) return { name: 'oak_sign', position: SIGN_POS, getSignText: () => signText };
            return { name: 'air', position: pos };
        },
        clearControlStates() { },
        async openChest() {
            return {
                containerItems: () => chestItems,
                async withdraw(type, metadata, count) {
                    const index = chestItems.findIndex((item) => item.type === type);
                    const item = chestItems.splice(index, 1)[0];
                    inventory.push({ ...item, count });
                },
                async deposit(type) {
                    const index = inventory.findIndex((item) => item.type === type);
                    chestItems.push(inventory.splice(index, 1)[0]);
                },
                close() { }
            };
        }
    };
    return { bot, inventory, chestItems };
}

test('take：從「HIRO_NAGA 釣竿飼料區」告示牌旁的箱子拿指定物品，記下箱子位置；任務結束後放回去', async () => {
    const { bot, inventory, chestItems } = createBot({
        inventory: [{ name: 'cooked_beef', type: 9, count: 20 }],
        chestItems: [{ name: 'fishing_rod', type: 5, count: 1 }, { name: 'dirt', type: 6, count: 64 }]
    });

    const record = await takeFromChest(bot, { names: ['fishing_rod'] }, () => true);
    assert.deepStrictEqual(record, { chest: [3, 64, 0], sign: undefined, names: ['fishing_rod'], warp: null });
    assert.ok(inventory.some((item) => item.name === 'fishing_rod'));
    assert.ok(chestItems.some((item) => item.name === 'dirt')); // 沒寫的不拿

    assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
    assert.ok(!inventory.some((item) => item.name === 'fishing_rod'));
    assert.ok(inventory.some((item) => item.name === 'cooked_beef')); // 不是借來的不放
});

test('take：箱子裡沒有、告示牌對不上、座標不是箱子，都丟出錯誤', async () => {
    const { bot } = createBot({ chestItems: [{ name: 'dirt', type: 6, count: 64 }] });
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], fromStorage: false }, () => true), /箱子裡沒有 wheat/);
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], sign: '飼料區B', fromStorage: false }, () => true), /找不到「HIRO_NAGA 飼料區B」告示牌/);
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], chest: [9, 9, 9], fromStorage: false }, () => true), /不是箱子/);
    // 指定座標就不看告示牌
    const other = createBot({ chestItems: [{ name: 'wheat', type: 7, count: 64 }], signText: ['別人', '釣竿飼料區'] });
    assert.ok(await takeFromChest(other.bot, { names: ['wheat'], chest: [3, 64, 0] }, () => true));
});

test('歸還：借的東西用完了就不用開箱；離箱子太遠就回報', async () => {
    const { bot } = createBot();
    let opened = false;
    bot.openChest = async () => { opened = true; };
    assert.deepStrictEqual(await returnToChests(bot, [{ chest: [3, 64, 0], names: ['fishing_rod'] }], () => true), []);
    assert.strictEqual(opened, false);

    bot.inventory.items = () => [{ name: 'wheat', type: 7, count: 10 }];
    bot.entity.position = new Vec3(500, 64, 0);
    const problems = await returnToChests(bot, [{ chest: [3, 64, 0], names: ['wheat'] }], () => true);
    assert.match(problems[0], /離箱子太遠/);
});

test('take first + optional：拿清單裡最前面有的一把劍；沒有就不拿也不報錯', async () => {
    const { bot, inventory } = createBot({
        chestItems: [
            { name: 'stone_sword', type: 21, count: 1 },
            { name: 'iron_sword', type: 22, count: 1 },
            { name: 'iron_sword', type: 22, count: 1 }
        ]
    });
    const swords = ['diamond_sword', 'iron_sword', 'stone_sword'];
    const record = await takeFromChest(bot, { names: swords, sign: '裝備區', first: true, optional: true, warp: '/warp HIRO_QQX_2' }, () => true)
        .catch((err) => err);
    // 告示牌寫的是「釣竿飼料區」，找不到「裝備區」：optional 不報錯
    assert.strictEqual(record, null);

    const equip = createBot({
        signText: ['HIRO_NAGA', '裝備區'],
        chestItems: [{ name: 'stone_sword', type: 21, count: 1 }, { name: 'iron_sword', type: 22, count: 1 }]
    });
    const taken = await takeFromChest(equip.bot, { names: swords, sign: '裝備區', first: true, optional: true, warp: '/warp HIRO_QQX_2' }, () => true);
    assert.deepStrictEqual(taken, { chest: [3, 64, 0], sign: '裝備區', names: ['iron_sword'], warp: '/warp HIRO_QQX_2' });
    assert.deepStrictEqual(equip.inventory.map((item) => item.name), ['iron_sword']);

    const empty = createBot({ signText: ['HIRO_NAGA', '裝備區'], chestItems: [{ name: 'dirt', type: 6, count: 1 }] });
    assert.strictEqual(await takeFromChest(empty.bot, { names: swords, sign: '裝備區', first: true, optional: true }, () => true), null);
    assert.strictEqual(inventory.length, 0);
});

test('歸還：離箱子太遠時先用拿東西前的 /warp 傳送回去再放', async () => {
    const { BORROW_CONFIG } = require('./borrow');
    BORROW_CONFIG.warpWaitMs = 5;
    const { bot, inventory, chestItems } = createBot({ inventory: [{ name: 'iron_sword', type: 22, count: 1 }] });
    bot.entity.position = new Vec3(800, 64, 7000); // 在打怪的地方
    const chats = [];
    bot.chat = (text) => {
        chats.push(text);
        bot.entity.position = new Vec3(1, 64, 0); // 傳送回裝備區
    };
    const problems = await returnToChests(bot, [{ chest: [3, 64, 0], names: ['iron_sword'], warp: '/warp HIRO_QQX_2' }], () => true);
    assert.deepStrictEqual(problems, []);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX_2']);
    assert.strictEqual(inventory.length, 0);
    assert.ok(chestItems.some((item) => item.name === 'iron_sword'));
});

test('take skipIfHave：身上已經有釣竿就不開箱，但記下箱子，結束後一樣歸還', async () => {
    const { bot, inventory, chestItems } = createBot({
        inventory: [{ name: 'fishing_rod', type: 5, count: 1 }],
        chestItems: [{ name: 'fishing_rod', type: 5, count: 1 }]
    });
    let opened = 0;
    const openChest = bot.openChest.bind(bot);
    bot.openChest = async (...args) => { opened += 1; return openChest(...args); };

    const record = await takeFromChest(bot, { names: ['fishing_rod'], skipIfHave: true, warp: '/warp HIRO_NAGA' }, () => true);
    assert.strictEqual(opened, 0);
    assert.deepStrictEqual(record, { chest: [3, 64, 0], sign: undefined, names: ['fishing_rod'], warp: '/warp HIRO_NAGA' });

    assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
    assert.strictEqual(inventory.length, 0);
    assert.strictEqual(chestItems.filter((item) => item.name === 'fishing_rod').length, 2);
});

test('take skipIfHave：身上沒有就照常開箱拿', async () => {
    const { bot, inventory } = createBot({ chestItems: [{ name: 'fishing_rod', type: 5, count: 1 }] });
    const record = await takeFromChest(bot, { names: ['fishing_rod'], skipIfHave: true }, () => true);
    assert.deepStrictEqual(record.names, ['fishing_rod']);
    assert.strictEqual(inventory.length, 1);
});

test('take via + skipIfHave：身上有劍就連傳送都省掉；結束時傳送過去、靠告示牌找到箱子歸還', async () => {
    const { BORROW_CONFIG } = require('./borrow');
    BORROW_CONFIG.warpWaitMs = 5;
    const { bot, inventory, chestItems } = createBot({
        inventory: [{ name: 'iron_sword', type: 22, count: 1 }],
        signText: ['HIRO_NAGA', '裝備區']
    });
    const atEquipArea = bot.findBlocks;
    bot.findBlocks = () => []; // 在打怪的地方，附近沒有裝備區告示牌
    bot.entity.position = new Vec3(800, 64, 7000);
    const chats = [];
    bot.chat = (text) => {
        chats.push(text);
        bot.entity.position = new Vec3(1, 64, 0);
        bot.findBlocks = atEquipArea;
    };
    const options = { names: ['diamond_sword', 'iron_sword'], sign: '裝備區', via: '/warp HIRO_QQX_2', first: true, optional: true, skipIfHave: true };

    const record = await takeFromChest(bot, options, () => true);
    assert.deepStrictEqual(chats, []); // 沒有傳送
    assert.deepStrictEqual(record, { chest: null, sign: '裝備區', names: ['iron_sword'], warp: '/warp HIRO_QQX_2' });

    assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX_2']);
    assert.strictEqual(inventory.length, 0);
    assert.ok(chestItems.some((item) => item.name === 'iron_sword'));
});

test('take via：身上沒劍才傳送去裝備區拿', async () => {
    const { BORROW_CONFIG } = require('./borrow');
    BORROW_CONFIG.warpWaitMs = 5;
    const { bot, inventory } = createBot({ signText: ['HIRO_NAGA', '裝備區'], chestItems: [{ name: 'diamond_sword', type: 23, count: 1 }] });
    const chats = [];
    bot.chat = (text) => chats.push(text);
    const record = await takeFromChest(bot, { names: ['diamond_sword', 'iron_sword'], sign: '裝備區', via: '/warp HIRO_QQX_2', first: true, optional: true, skipIfHave: true }, () => true);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX_2']);
    assert.deepStrictEqual(record.names, ['diamond_sword']);
    assert.strictEqual(inventory.length, 1);
});

test('公共箱子先跳出規章畫面：點綠色旗幟同意後重新開箱，照常拿東西', async () => {
    Object.assign(signChest.SIGN_CHEST_CONFIG, { afterOpenWaitMs: 0, rulesAcceptWaitMs: 5, rulesClickTimeoutMs: 5 });
    const { bot, inventory } = createBot({ chestItems: [{ name: 'bone_meal', type: 8, count: 64 }] });
    const openChest = bot.openChest.bind(bot);
    let agreed = false;
    const clicked = [];
    bot.once = () => { };
    bot.removeListener = () => { };
    bot.closeWindow = () => { };
    bot.clickWindow = async (slot) => {
        clicked.push(slot);
        agreed = true;
    };
    bot.openChest = async (...args) => {
        if (agreed) return openChest(...args);
        const rules = { name: 'paper', slot: 11 };
        const agree = { name: 'green_banner', slot: 15 };
        const slots = new Array(27 + 36).fill(null);
        slots[11] = rules;
        slots[15] = agree;
        return { title: '"規章"', slots, inventoryStart: 27, containerItems: () => [rules, agree], close() { } };
    };

    const record = await takeFromChest(bot, { names: ['bone_meal'], chest: [3, 64, 0], count: 64 }, () => true);
    assert.deepStrictEqual(clicked, [15]);
    assert.ok(record);
    assert.ok(inventory.some((item) => item.name === 'bone_meal'));
    assert.strictEqual(signChest.findAgreeButton({ slots: [null, { name: 'green_banner', slot: 1 }], inventoryStart: 1 }), null); // 背包裡的旗幟不算
});

test('找不到告示牌時附上 BOT 位置；上次找到過就算距離，太遠提醒可能沒傳送到平常的位置', () => {
    const { bot } = createBot({ signText: ['HIRO_NAGA', '測試區'] });
    assert.ok(signChest.findSignChest(bot, '測試區').chest);             // 先找到一次，記下 (3, 65, 0)
    bot.entity.position = new Vec3(3, 40, 0);                         // 掉到 25 格下面
    bot.findBlocks = () => [];
    const { reason } = signChest.findSignChest(bot, '測試區');
    assert.match(reason, /BOT 在 \(3, 40, 0\)/);
    assert.match(reason, /上次找到的告示牌在 \(3, 65, 0\)，相距 25 格/);
    assert.match(reason, /高度差 25 格/);
});


test('take：拿到一半背包滿了（destination full）還是記得拿了什麼，結束後還得回去', async () => {
    const { bot, inventory } = createBot({ chestItems: [{ name: 'wheat', type: 7, count: 1664 }] });
    const chest = await bot.openChest();
    bot.openChest = async () => ({
        ...chest,
        async withdraw() {
            inventory.push({ name: 'wheat', type: 7, count: 1400 }); // 背包裝到滿就停
            throw new Error('destination full');
        }
    });
    const record = await takeFromChest(bot, { names: ['wheat'] }, () => true);
    assert.deepStrictEqual(record.names, ['wheat']);
    bot.openChest = async () => chest;
    assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
    assert.ok(!inventory.some((item) => item.name === 'wheat'));
});

test('take 防呆：告示牌找不到（被擋、沒載入）就翻伸手可得的箱子；第一個沒有換下一個，太遠的不翻', async () => {
    const near = new Vec3(1, 64, 1);
    const far = new Vec3(9, 64, 0);
    const boxes = new Map([[near.toString(), [{ name: 'dirt', type: 6, count: 64 }]], [CHEST_POS.toString(), [{ name: 'wheat', type: 7, count: 640 }]], [far.toString(), [{ name: 'wheat', type: 7, count: 64 }]]]);
    const inventory = [];
    let opened = null;
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 5 }, { name: 'chest', id: 6 }] },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        findBlocks: ({ matching }) => (matching.includes(6) ? [near, CHEST_POS, far] : []),
        blockAt: (pos) => (boxes.has(pos.toString()) ? { name: 'chest', position: pos } : { name: 'air', position: pos }),
        clearControlStates() { },
        async openChest(block) {
            opened = boxes.get(block.position.toString());
            const items = opened;
            return {
                containerItems: () => items,
                async withdraw(type, metadata, count) { inventory.push({ ...items.find((it) => it.type === type), count }); },
                close() { }
            };
        }
    };
    const record = await takeFromChest(bot, { names: ['wheat'], count: 128 }, () => true);
    assert.deepStrictEqual(record.chest, [3, 64, 0]);
    assert.deepStrictEqual(inventory.map((it) => `${it.name}x${it.count}`), ['wheatx128']);
    // 伸手可得的都沒有：照樣丟錯，說明翻過了
    boxes.get(CHEST_POS.toString()).length = 0;
    inventory.length = 0;
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], count: 128, fromStorage: false }, () => true), /伸手可得的箱子也沒有 wheat/);
});

test('歸還 uncraft：身上剩的紅石方塊先拆回紅石粉再放，箱子只放紅石粉', async () => {
    const { bot, inventory, chestItems } = createBot({
        inventory: [{ name: 'redstone', type: 7, count: 30 }, { name: 'redstone_block', type: 8, count: 2 }]
    });
    const harvest = require('./harvest');
    const saved = harvest.craftAll;
    harvest.craftAll = async (b, item) => {
        assert.strictEqual(item, 'redstone');
        const block = inventory.find((it) => it.name === 'redstone_block');
        const n = block ? block.count : 0;
        if (block) inventory.splice(inventory.indexOf(block), 1);
        inventory.find((it) => it.name === 'redstone').count += n * 9;
        return n * 9;
    };
    try {
        const record = { chest: [3, 64, 0], names: ['redstone'], uncraft: { item: 'redstone_block', into: 'redstone' }, warp: null };
        assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
        assert.deepStrictEqual(chestItems.map((it) => `${it.name}x${it.count}`), ['redstonex48']);
        assert.deepStrictEqual(inventory, []);
    } finally {
        harvest.craftAll = saved;
    }
});

test('take 釣竿：箱子裡沒有、倉儲清單也沒有釣竿但有線和木棍 → 去地下倉儲拿材料做 2 把，傳送回任務點，結束後放回同一個箱子', async () => {
    const { bot, inventory, chestItems } = createBot({ chestItems: [{ name: 'dirt', type: 6, count: 64 }] });
    const chats = [];
    bot.chat = (text) => chats.push(text);
    const saved = { ...borrow.deps };
    borrow.deps.storedNames = () => new Set(['string']);  // 木棍倉庫沒有也行（門口原木箱做得出來）
    borrow.deps.recipeMaterials = (b, product) => (product === 'fishing_rod' ? ['stick', 'stick', 'stick', 'string', 'string'] : null);
    const savedWait = borrow.BORROW_CONFIG.warpWaitMs;
    borrow.BORROW_CONFIG.warpWaitMs = 1;
    const calls = [];
    borrow.deps.craftFromStorage = async (b, product, count) => {
        calls.push([product, count]);
        inventory.push({ name: 'fishing_rod', type: 5, count: 1 }, { name: 'fishing_rod', type: 5, count: 1 });
        return { ok: true, made: 2 };
    };
    try {
        const record = await takeFromChest(bot, { names: ['fishing_rod'], skipIfHave: true, warp: '/warp HIRO_NAGA' }, () => true);
        assert.deepStrictEqual(calls, [['fishing_rod', 2]]);
        assert.deepStrictEqual(chats, ['/warp HIRO_NAGA']); // 做好傳送回任務點
        assert.deepStrictEqual(record, { chest: [3, 64, 0], sign: undefined, names: ['fishing_rod'], warp: '/warp HIRO_NAGA' });
        assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
        assert.strictEqual(chestItems.filter((item) => item.name === 'fishing_rod').length, 2); // 兩把都放回箱子
        // 倉儲清單沒有、也做不出來的照舊丟錯；craft: 0 也不做
        await assert.rejects(takeFromChest(bot, { names: ['carrot'] }, () => true), /箱子裡沒有 carrot/);
        calls.length = 0;
        chestItems.splice(0, chestItems.length, { name: 'dirt', type: 6, count: 64 });
        await assert.rejects(takeFromChest(bot, { names: ['fishing_rod'], craft: 0 }, () => true), /箱子裡沒有 fishing_rod/);
        assert.deepStrictEqual(calls, []);
    } finally {
        Object.assign(borrow.deps, saved);
        borrow.BORROW_CONFIG.warpWaitMs = savedWait;
    }
});

test('take 釣竿：做不出來就發出「做不下去」（任務模式寫卡住記錄、跳過任務），步驟停下', async () => {
    const { bot } = createBot({ chestItems: [] });
    bot.chat = () => { };
    const events = [];
    bot.emit = (name, payload) => events.push([name, payload]);
    const saved = { ...borrow.deps };
    borrow.deps.storedNames = () => new Set(['string', 'stick']);
    borrow.deps.recipeMaterials = () => ['stick', 'string'];
    borrow.deps.craftFromStorage = async () => ({ ok: false, made: 0, reason: '線不夠：要 4 個，身上 0 個' });
    try {
        await assert.rejects(takeFromChest(bot, { names: ['fishing_rod'] }, () => true), /自己做釣竿也失敗：線不夠/);
        assert.strictEqual(events.length, 1);
        assert.strictEqual(events[0][0], GIVE_UP_EVENT);
        assert.match(events[0][1].reason, /箱子裡沒有 fishing_rod，自己做釣竿也失敗：線不夠/);
    } finally {
        Object.assign(borrow.deps, saved);
    }
});

test('take 小麥：箱子裡沒有就去地下倉儲拿 count 個，傳送回任務點，結束後剩的放回箱子；倉庫也沒有就跳過任務', async () => {
    const { bot, inventory, chestItems } = createBot({ chestItems: [] });
    const chats = [];
    bot.chat = (text) => chats.push(text);
    const events = [];
    bot.emit = (name, payload) => events.push([name, payload]);
    const saved = { ...borrow.deps };
    const savedWait = borrow.BORROW_CONFIG.warpWaitMs;
    borrow.BORROW_CONFIG.warpWaitMs = 1;
    borrow.deps.storedNames = () => new Set(['wheat']);
    const asked = [];
    borrow.deps.takeFromStorage = async (b, name, amount) => {
        asked.push([name, amount]);
        inventory.push({ name: 'wheat', type: 7, count: amount });
        return { ok: true, got: amount };
    };
    try {
        const record = await takeFromChest(bot, { names: ['wheat'], count: 128, warp: '/warp HIRO_NAGA' }, () => true);
        assert.deepStrictEqual(asked, [['wheat', 128]]);
        assert.deepStrictEqual(chats, ['/warp HIRO_NAGA']);
        assert.deepStrictEqual(record, { chest: [3, 64, 0], sign: undefined, names: ['wheat'], warp: '/warp HIRO_NAGA' });
        assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
        assert.ok(chestItems.some((item) => item.name === 'wheat')); // 剩的放回箱子

        chestItems.length = 0;
        borrow.deps.takeFromStorage = async () => ({ ok: false, got: 0, reason: '倉庫的小麥箱子裡沒有了' });
        await assert.rejects(takeFromChest(bot, { names: ['wheat'], count: 128 }, () => true), /地下倉儲也拿不到小麥/);
        assert.strictEqual(events.length, 1);
        assert.strictEqual(events[0][0], GIVE_UP_EVENT);
        assert.match(events[0][1].reason, /倉庫的小麥箱子裡沒有了/);
    } finally {
        Object.assign(borrow.deps, saved);
        borrow.BORROW_CONFIG.warpWaitMs = savedWait;
    }
});

test('歸還：箱子滿了放不進去（漏斗一直補貨的公共箱），記在 chestFull；其他問題只記在 unreturned', async () => {
    const { bot } = createBot({ inventory: [{ name: 'bone_meal', type: 8, count: 40 }] });
    const open = bot.openChest;
    bot.openChest = async (...args) => {
        const chest = await open(...args);
        chest.deposit = async () => { throw new Error('destination full'); };
        return chest;
    };
    const full = { chest: [3, 64, 0], names: ['bone_meal'] };
    const far = { chest: [900, 64, 0], names: ['bone_meal'] };
    const problems = await returnToChests(bot, [full, far], () => true);
    assert.strictEqual(problems.length, 2);
    assert.ok(problems.chestFull.has(full));
    assert.ok(!problems.chestFull.has(far));
    assert.ok(problems.unreturned.has(far) && problems.unreturned.has(full));
});

test('歸還：中途伺服器說箱子滿了，就跟伺服器對一次背包；對完身上還有就不印「已放回」，算箱子滿', async () => {
    const { bot, inventory } = createBot({ inventory: [{ name: 'bone_meal', type: 8, count: 40 }] });
    const open = bot.openChest;
    bot.openChest = async (...args) => {
        const chest = await open(...args);
        // BOT 以為放進去了（背包少了），伺服器卻說滿了
        chest.deposit = async (type) => {
            const index = inventory.findIndex((item) => item.type === type);
            if (index >= 0) inventory.splice(index, 1);
            throw new Error('destination full');
        };
        return chest;
    };
    const saved = borrow.deps.syncInventory;
    const logs = [];
    const log = console.log;
    try {
        // 對完背包：伺服器說身上其實還有 40 個
        borrow.deps.syncInventory = async () => { inventory.push({ name: 'bone_meal', type: 8, count: 40 }); return true; };
        console.log = (...args) => logs.push(args.join(' '));
        const record = { chest: [3, 64, 0], names: ['bone_meal'] };
        const problems = await returnToChests(bot, [record], () => true);
        console.log = log;
        assert.ok(!logs.some((line) => line.includes('已放回')), logs.join('\n'));
        assert.match(problems[0], /身上還有 .*×40 沒放進去/);
        assert.ok(problems.chestFull.has(record));
    } finally {
        console.log = log;
        borrow.deps.syncInventory = saved;
    }
});

// ── 通用的「箱子沒有／不夠就去地下倉儲」──
async function withStorage(stub, fn) {
    const saved = { ...borrow.deps };
    const savedWait = borrow.BORROW_CONFIG.warpWaitMs;
    borrow.BORROW_CONFIG.warpWaitMs = 1;
    Object.assign(borrow.deps, stub);
    try {
        return await fn();
    } finally {
        Object.assign(borrow.deps, saved);
        borrow.BORROW_CONFIG.warpWaitMs = savedWait;
    }
}

test('take 任何物品：箱子裡沒有、倉儲清單有就去拿（不用一個一個登記）；清單沒有就不去，照舊丟錯', async () => {
    const { bot, inventory } = createBot({ chestItems: [] });
    const chats = [];
    bot.chat = (text) => chats.push(text);
    const asked = [];
    await withStorage({
        storedNames: () => new Set(['cobblestone']),
        takeFromStorage: async (b, name, amount) => { asked.push([name, amount]); inventory.push({ name, type: 1, count: amount }); return { ok: true, got: amount }; }
    }, async () => {
        const record = await takeFromChest(bot, { names: ['cobblestone'], count: 256, warp: '/warp X' }, () => true);
        assert.deepStrictEqual(asked, [['cobblestone', 256]]);
        assert.deepStrictEqual(record.names, ['cobblestone']);
        assert.deepStrictEqual(chats, ['/warp X']);
        // 清單沒有剪刀：不去倉庫（不白跑一趟）
        await assert.rejects(takeFromChest(bot, { names: ['shears'] }, () => true), /箱子裡沒有 shears/);
        assert.strictEqual(asked.length, 1);
        // fromStorage: false 就算清單有也不去
        await assert.rejects(takeFromChest(bot, { names: ['cobblestone'], count: 64, fromStorage: false }, () => true), /箱子裡沒有 cobblestone/);
        assert.strictEqual(asked.length, 1);
    });
});

test('take 數量不夠：箱子只有 100 個、任務要 200 → 差的 100 個去倉庫補，補完傳送回任務點；倉庫補不到就用拿到的繼續', async () => {
    const { bot, inventory, chestItems } = createBot({ chestItems: [{ name: 'cobblestone', type: 1, count: 100 }] });
    const chats = [];
    bot.chat = (text) => chats.push(text);
    const asked = [];
    let stock = true;
    await withStorage({
        storedNames: () => new Set(['cobblestone']),
        takeFromStorage: async (b, name, amount) => {
            asked.push([name, amount]);
            if (!stock) return { ok: false, got: 0, reason: '倉庫的鵝卵石箱子裡沒有了' };
            inventory.push({ name, type: 1, count: amount });
            return { ok: true, got: amount };
        }
    }, async () => {
        const record = await takeFromChest(bot, { names: ['cobblestone'], count: 256, need: 200, warp: '/warp X' }, () => true);
        assert.deepStrictEqual(record.chest, [3, 64, 0]);
        assert.deepStrictEqual(asked, [['cobblestone', 100]]);   // 只補到真的要的量，不是補成整組
        assert.deepStrictEqual(chats, ['/warp X']);
        // 倉庫也沒有：不丟錯、不跳過任務，用拿到的
        inventory.length = 0;
        chestItems.push({ name: 'cobblestone', type: 1, count: 50 });
        stock = false;
        const again = await takeFromChest(bot, { names: ['cobblestone'], count: 64, warp: '/warp X' }, () => true);
        assert.ok(again);
        assert.deepStrictEqual(asked[1], ['cobblestone', 14]);
        // 夠了就不去
        inventory.length = 0;
        chestItems.push({ name: 'cobblestone', type: 1, count: 64 });
        await takeFromChest(bot, { names: ['cobblestone'], count: 64 }, () => true);
        assert.strictEqual(asked.length, 2);
    });
});

test('take first（劍從好排到差）：箱子沒有 → 挑倉儲清單有的第一種去拿 1 把；optional 的倉庫也拿不到就空手繼續，不跳過任務', async () => {
    const { bot, inventory } = createBot({ chestItems: [] });
    bot.registry.itemsByName = { iron_sword: { stackSize: 1 } };
    bot.chat = () => { };
    const events = [];
    bot.emit = (name) => events.push(name);
    const asked = [];
    let ok = true;
    await withStorage({
        storedNames: () => new Set(['iron_sword', 'stone_sword']),
        takeFromStorage: async (b, name, amount) => {
            asked.push([name, amount]);
            if (!ok) return { ok: false, got: 0, reason: '箱子裡沒有了' };
            inventory.push({ name, type: 3, count: amount });
            return { ok: true, got: amount };
        }
    }, async () => {
        const names = ['diamond_sword', 'iron_sword', 'stone_sword'];
        const record = await takeFromChest(bot, { names, first: true, optional: true }, () => true);
        assert.deepStrictEqual(asked, [['iron_sword', 1]]);
        assert.deepStrictEqual(record.names, ['iron_sword']);
        inventory.length = 0;
        ok = false;
        assert.strictEqual(await takeFromChest(bot, { names, first: true, optional: true }, () => true), null);
        assert.deepStrictEqual(events, []);  // optional：不發「做不下去」
    });
});

test('supplyPlan：清單有 → storage；沒有但材料都有（木棍不用）→ craft；還沒設定倉儲、材料缺 → 說原因', () => {
    const bot = {};
    const plan = (stored, materials, opts) => {
        const saved = { ...borrow.deps };
        Object.assign(borrow.deps, { storedNames: () => stored, recipeMaterials: () => materials });
        try { return borrow.supplyPlan(bot, 'fishing_rod', opts); } finally { Object.assign(borrow.deps, saved); }
    };
    assert.strictEqual(plan(new Set(['fishing_rod']), null).mode, 'storage');
    assert.strictEqual(plan(new Set(['string']), ['stick', 'string']).mode, 'craft');
    assert.strictEqual(plan(new Set(['string']), ['stick', 'string'], { allowCraft: false }).mode, null);
    assert.match(plan(new Set(['stick']), ['stick', 'string']).why, /材料線也沒有/);
    assert.match(plan(null, null).why, /還沒設定分類倉儲/);
});

// 有耐久的釣竿：registry 標 maxDurability，箱子視窗有背包那段的格子（Shift 點那格就放進箱子）
function rodBot(chestRods) {
    const { bot, inventory, chestItems } = createBot({ chestItems: chestRods });
    bot.registry.itemsByName = { fishing_rod: { name: 'fishing_rod', maxDurability: 64, stackSize: 1 } };
    let container = null;
    bot.openChest = async () => {
        container = {
            containerItems: () => chestItems,
            inventoryStart: 0,
            get inventoryEnd() { return inventory.length; },
            get slots() { return inventory; },
            async withdraw(type) {
                inventory.push(...chestItems.filter((item) => item.type === type));
                for (let i = chestItems.length - 1; i >= 0; i--) if (chestItems[i].type === type) chestItems.splice(i, 1);
            },
            close() { container = null; }
        };
        return container;
    };
    bot.clickWindow = async (slot) => { chestItems.push(inventory.splice(slot, 1)[0]); };
    return { bot, inventory, chestItems };
}
const rod = (used) => ({ name: 'fishing_rod', type: 5, count: 1, maxDurability: 64, durabilityUsed: used });

test('拿釣竿：寫了數量就只拿這麼多，耐久剩最多的先拿', async () => {
    const saved = { ...borrow.BORROW_CONFIG };
    borrow.BORROW_CONFIG.actionPauseMs = 0;
    borrow.BORROW_CONFIG.repairItems = []; // 這個測試不修（箱子裡磨損的不拿）
    try {
        const { bot, inventory } = createBot({ chestItems: [] });
        bot.registry.itemsByName = { fishing_rod: { name: 'fishing_rod', maxDurability: 64, stackSize: 1 } };
        const box = [rod(50), rod(5), rod(60), rod(0), rod(30)]; // 箱子 5 格（槽 0–4），後面是背包
        bot.openChest = async () => ({
            containerItems: () => box.filter(Boolean),
            inventoryStart: 5,
            get slots() { return [...box, ...inventory]; },
            async withdraw() { throw new Error('有耐久的東西不該整種拿'); },
            close() { }
        });
        bot.clickWindow = async (slot) => { inventory.push(box[slot]); box[slot] = null; };
        const record = await takeFromChest(bot, { names: ['fishing_rod'], count: 2 }, () => true);
        assert.deepStrictEqual(inventory.map((it) => it.durabilityUsed).sort((a, b) => a - b), [0, 5]);
        assert.deepStrictEqual(record.counts, { fishing_rod: 2 });
        assert.strictEqual(box.filter(Boolean).length, 3);
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
    }
});

test('歸還釣竿：只還借的數量、耐久好的先還；釣魚釣上來多的留在身上（存倉收進地下倉庫）', async () => {
    const saved = { ...borrow.BORROW_CONFIG };
    borrow.BORROW_CONFIG.actionPauseMs = 0;
    borrow.BORROW_CONFIG.repairItems = []; // 這個測試不修
    try {
        const { bot, inventory, chestItems } = rodBot([rod(10), rod(30)]);
        const record = await takeFromChest(bot, { names: ['fishing_rod'] }, () => true);
        assert.deepStrictEqual(record.counts, { fishing_rod: 2 });
        assert.strictEqual(chestItems.length, 0);
        inventory.push(rod(0), rod(60), rod(50)); // 釣上來 3 把
        assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
        assert.deepStrictEqual(chestItems.map((it) => it.durabilityUsed).sort((a, b) => a - b), [0, 10]); // 最好的兩把還回去
        assert.deepStrictEqual(inventory.map((it) => it.durabilityUsed).sort((a, b) => a - b), [30, 50, 60]);
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
    }
});

test('歸還釣竿：用壞的就算了，剩幾把還幾把；身上本來就有的（skipIfHave）照身上的數量還', async () => {
    const saved = { ...borrow.BORROW_CONFIG };
    borrow.BORROW_CONFIG.actionPauseMs = 0;
    borrow.BORROW_CONFIG.repairItems = [];
    try {
        const { bot, inventory, chestItems } = rodBot([rod(10), rod(30), rod(40)]);
        const record = await takeFromChest(bot, { names: ['fishing_rod'] }, () => true);
        inventory.splice(0, 2); // 釣壞兩把
        await returnToChests(bot, [record], () => true);
        assert.strictEqual(chestItems.length, 1);
        assert.strictEqual(inventory.length, 0);

        const other = rodBot([]);
        other.inventory.push(rod(5), rod(6));
        const owned = await takeFromChest(other.bot, { names: ['fishing_rod'], skipIfHave: true }, () => true);
        assert.deepStrictEqual(owned.counts, { fishing_rod: 2 });
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
    }
});

test('planRepair：剩不到一半的，跟另一把加起來不超過全新的合；有附魔的不合', () => {
    const r = (slot, remaining, enchanted = false) => ({ slot, remaining, max: 64, enchanted });
    assert.deepStrictEqual(borrow.planRepair([r(9, 60), r(10, 10), r(11, 40)]), [10, 11]);   // 10＋40 ≤ 64
    assert.strictEqual(borrow.planRepair([r(9, 40), r(10, 50)]), null);                       // 都還剩一半以上
    assert.strictEqual(borrow.planRepair([r(9, 20), r(10, 60)]), null);                       // 合了浪費
    assert.strictEqual(borrow.planRepair([r(9, 5, true), r(10, 20)]), null);                  // 有附魔的不合，剩一把
    assert.strictEqual(borrow.planRepair([r(9, 64), r(10, 10)]), null);                       // 全新的不算
    assert.deepStrictEqual(borrow.planRepair([r(9, 5), r(10, 8), r(11, 30)]), [9, 10]);       // 最爛的先跟次爛的合
});

test('歸還釣竿：磨損嚴重的先兩把合成一把，再照借的數量還', async () => {
    const saved = { ...borrow.BORROW_CONFIG };
    const savedCombine = borrow.deps.combine;
    borrow.BORROW_CONFIG.actionPauseMs = 0;
    try {
        const { bot, inventory, chestItems } = rodBot([rod(60), rod(50), rod(0)]);
        const record = await takeFromChest(bot, { names: ['fishing_rod'] }, () => true);
        inventory.forEach((it, i) => { it.slot = 9 + i; });
        const combined = [];
        borrow.deps.combine = async (b, slotA, slotB) => {
            combined.push([slotA, slotB]);
            const a = inventory.find((it) => it.slot === slotA);
            const c = inventory.find((it) => it.slot === slotB);
            inventory.splice(inventory.indexOf(c), 1);
            a.durabilityUsed = Math.max(0, 64 - ((64 - a.durabilityUsed) + (64 - c.durabilityUsed) + 3));
            return true;
        };
        await returnToChests(bot, [record], () => true);
        assert.deepStrictEqual(combined, [[9, 10]]);              // 剩 4、14 的兩把合起來
        assert.strictEqual(chestItems.length, 2);                 // 借 3 把、合成後剩 2 把，全部還
        assert.deepStrictEqual(chestItems.map((it) => it.durabilityUsed).sort((a, b) => a - b), [0, 43]);
        assert.strictEqual(inventory.length, 0);
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
        borrow.deps.combine = savedCombine;
    }
});

test('pickDurable：先拿耐久好的；耐久總計不夠多拿；箱子裡兩個以上磨損嚴重的一起拿出來修', () => {
    const r = (used) => ({ name: 'fishing_rod', maxDurability: 64, durabilityUsed: used });
    const saved = { ...borrow.BORROW_CONFIG };
    try {
        // 全新兩把：32 次＋備用 64 = 96，128 夠了，只拿 2 把
        assert.deepStrictEqual(borrow.pickDurable([r(0), r(0), r(0)], 2, 96).picks, [0, 1]);
        // 剩 40、40、30：80 不夠 96，多拿第 3 把（110）
        const more = borrow.pickDurable([r(24), r(24), r(34)], 2, 96);
        assert.strictEqual(more.picks.length, 3);
        // 身上已經有的算進去
        assert.strictEqual(borrow.pickDurable([r(24), r(24), r(34)], 1, 96, 64).picks.length, 1);
        // 最多拿 maxDurableTake 個
        borrow.BORROW_CONFIG.maxDurableTake = 3;
        borrow.BORROW_CONFIG.repairTakeMax = 0;
        assert.strictEqual(borrow.pickDurable(Array(10).fill(r(60)), 1, 500).picks.length, 3);
        Object.assign(borrow.BORROW_CONFIG, saved);
        // 剩下的有 3 把磨損嚴重（剩 < 32）：拿 2 把出來修（成對）；只有 1 把就不拿
        const worn = borrow.pickDurable([r(0), r(0), r(40), r(50), r(60)], 2, 96);
        assert.deepStrictEqual(worn.picks, [0, 1, 2, 3]);
        assert.strictEqual(worn.extra, 2);
        assert.strictEqual(worn.total, 128);
        assert.strictEqual(borrow.pickDurable([r(0), r(0), r(40)], 2, 96).extra, 0);
        // 有附魔的不拿來修
        const enchanted = { ...r(40), enchants: [{ name: 'lure', lvl: 1 }] };
        assert.strictEqual(borrow.pickDurable([r(0), r(0), enchanted, r(50)], 2, 96).extra, 0);
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
    }
});

test('拿釣竿：箱子裡有兩把以上磨損嚴重的，一起拿出來現場合成修好，結束後記得還', async () => {
    const saved = { ...borrow.BORROW_CONFIG };
    const savedCombine = borrow.deps.combine;
    borrow.BORROW_CONFIG.actionPauseMs = 0;
    try {
        const { bot, inventory } = createBot({ chestItems: [] });
        bot.registry.itemsByName = { fishing_rod: { name: 'fishing_rod', maxDurability: 64, stackSize: 1 } };
        const box = [rod(50), rod(0), rod(60), rod(0)];
        bot.openChest = async () => ({
            containerItems: () => box.filter(Boolean),
            inventoryStart: 4,
            get slots() { return [...box, ...inventory]; },
            async withdraw() { throw new Error('有耐久的東西不該整種拿'); },
            close() { }
        });
        bot.clickWindow = async (slot) => { inventory.push({ ...box[slot], slot: 9 + inventory.length }); box[slot] = null; };
        const combined = [];
        borrow.deps.combine = async (b, slotA, slotB) => {
            combined.push([slotA, slotB].sort());
            const c = inventory.find((it) => it.slot === slotB);
            inventory.splice(inventory.indexOf(c), 1);
            inventory.find((it) => it.slot === slotA).durabilityUsed = 40;
            return true;
        };
        const record = await takeFromChest(bot, { names: ['fishing_rod'], count: 2, durability: 96 }, () => true);
        assert.strictEqual(box.filter(Boolean).length, 0);                 // 2 把好的＋2 把磨損的都拿了
        assert.deepStrictEqual(combined, [[11, 12]]);                      // 磨損的兩把合成一把
        assert.deepStrictEqual(inventory.map((it) => it.durabilityUsed).sort((a, b) => a - b), [0, 0, 40]);
        assert.deepStrictEqual(record.counts, { fishing_rod: 4 });        // 合成後 3 把，結束時都還得回去
    } finally {
        Object.assign(borrow.BORROW_CONFIG, saved);
        borrow.deps.combine = savedCombine;
    }
});
