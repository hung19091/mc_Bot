const test = require('node:test');
const assert = require('node:assert');
const registry = require('prismarine-registry')('1.20.4');
const { isInventoryFull, canCraft, describeBag, readyWhenFull } = require('./craft');

function createBot({ empty, items = [], recipes2x2 = [], recipes3x3 = [] }) {
    return {
        registry,
        inventory: { emptySlotCount: () => empty, items: () => items },
        recipesFor: (id, meta, count, withTable) => (withTable ? recipes3x3 : recipes2x2),
        recipesAll: () => [{ delta: [{ id: registry.itemsByName.basalt.id, count: -4 }, { id: registry.itemsByName.polished_basalt.id, count: 4 }] }]
    };
}

test('isInventoryFull：背包沒有空格才算滿', () => {
    assert.strictEqual(isInventoryFull(createBot({ empty: 0 })), true);
    assert.strictEqual(isInventoryFull(createBot({ empty: 1 })), false);
});

test('canCraft：2×2 能合就算；3×3 要身上有工作台', () => {
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes2x2: [{}] }), 'polished_basalt'), true);
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes3x3: [{}] }), 'furnace'), false);
    assert.strictEqual(canCraft(createBot({ empty: 0, recipes3x3: [{}], items: [{ name: 'crafting_table' }] }), 'furnace'), true);
});

test('describeBag：列出空格、材料數，並說還在等什麼', () => {
    const items = [{ name: 'basalt', count: 64 }, { name: 'basalt', count: 10 }];
    assert.strictEqual(describeBag(createBot({ empty: 3, items, recipes2x2: [{}] }), 'polished_basalt', true),
        '空格 3、basalt 74 個、能合成 是、→ 還有 3 格空、材料也還不夠任務用，繼續撿');
    assert.strictEqual(describeBag(createBot({ empty: 0, items, recipes2x2: [{}] }), 'polished_basalt', true),
        '空格 0、basalt 74 個、能合成 是、→ 該去合成了');
    assert.strictEqual(describeBag(createBot({ empty: 0, items: [] }), 'polished_basalt', true),
        '空格 0、basalt 0 個、能合成 否、→ 材料不夠');
});

test('readyWhenFull：背包滿了，或材料已經夠任務還差的量就出發；不能合成就不出發', () => {
    const items = [{ name: 'basalt', count: 64 }, { name: 'basalt', count: 64 }, { name: 'basalt', count: 64 }, { name: 'basalt', count: 64 }];
    const bot = createBot({ empty: 5, items, recipes2x2: [{}] });
    assert.strictEqual(readyWhenFull(bot, 'polished_basalt', 256), true);  // 256 個剛好夠
    assert.strictEqual(readyWhenFull(bot, 'polished_basalt', 300), false); // 還不夠，背包也沒滿
    assert.strictEqual(readyWhenFull(bot, 'polished_basalt', null), false); // 讀不到任務進度就等滿
    assert.strictEqual(readyWhenFull(bot, 'polished_basalt', 0), false);   // 任務已經達標
    assert.strictEqual(readyWhenFull(createBot({ empty: 0, items, recipes2x2: [{}] }), 'polished_basalt', null), true);
    assert.strictEqual(readyWhenFull(createBot({ empty: 0, items }), 'polished_basalt', 10), false);
});

test('describeBag：列出空格是哪幾格、材料以外的東西、左手（左手不算空格）', () => {
    const slots = new Array(46).fill(null);
    for (let i = 9; i < 44; i++) slots[i] = { name: 'basalt', count: 64 };
    slots[10] = { name: 'diamond_pickaxe', count: 1 };
    slots[45] = { name: 'shield', count: 1 };
    const items = slots.slice(9, 45).filter(Boolean);
    const bot = createBot({ empty: 1, items, recipes2x2: [{}] });
    Object.assign(bot.inventory, { slots, inventoryStart: 9, inventoryEnd: 45 });
    assert.strictEqual(describeBag(bot, 'polished_basalt', true),
        '空格 1（槽 44）、basalt 2176 個、其他 diamond_pickaxe×1、左手 shield×1、能合成 是、→ 還有 1 格空、材料也還不夠任務用，繼續撿');
});

test('原地合成：背包滿了又沒材料，傳送去丟雜物（材料、工作台留著），丟完 /back 回來', async () => {
    const { Vec3 } = require('vec3');
    const { startCraftLoop, stopCraftLoop, CRAFT_CONFIG } = require('./craft');
    const { TOSS_TRIP_CONFIG } = require('../mining/storage');
    const { TOSS_CONFIG } = require('../core/items');
    Object.assign(CRAFT_CONFIG, { checkEveryMs: 5, fullStuckMs: 0, syncEveryMs: 1e9, reportEveryMs: 1e9 });
    Object.assign(TOSS_TRIP_CONFIG, { warpWaitMs: 0 });
    Object.assign(TOSS_CONFIG, { pauseMs: 0, settleMs: 0 });

    const SPOT = new Vec3(0, 64, 0);
    let items = [
        ...Array.from({ length: 34 }, () => ({ name: 'polished_basalt', count: 64 })),
        { name: 'basalt', count: 2 }, { name: 'crafting_table', count: 1 }
    ];
    const chats = [];
    const bot = {
        registry,
        entity: { position: SPOT.clone(), yaw: 0 },
        currentWindow: null,
        inventory: { emptySlotCount: () => 36 - items.length, items: () => items },
        recipesFor: () => [],   // basalt 只有 2 個，合不了
        recipesAll: () => [{ delta: [{ id: registry.itemsByName.basalt.id, count: -4 }, { id: registry.itemsByName.polished_basalt.id, count: 4 }] }],
        look: async () => {},
        tossStack: async (item) => { items = items.filter((it) => it !== item); },
        chat(text) {
            chats.push(text);
            if (text === TOSS_TRIP_CONFIG.tossWarp) bot.entity.position = new Vec3(500, 70, 500);
            if (text === TOSS_TRIP_CONFIG.backCommand) bot.entity.position = SPOT.clone();
        }
    };
    assert.ok(startCraftLoop(bot, { item: 'polished_basalt', whenFull: true }));
    const deadline = Date.now() + 2000;
    while (!chats.includes('/back') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    stopCraftLoop();
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX', '/back']);
    assert.deepStrictEqual(items.map((it) => it.name), ['basalt', 'crafting_table']);
    assert.ok(bot.entity.position.equals(SPOT));
});
