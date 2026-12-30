const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const config = require('../../config');
const mend = require('./mendRepair');

const FAST = { checkEveryMs: 5, noProgressMs: 60, maxMs: 2000, reportEveryMs: 100000, retryAfterGiveUpMs: 1000000 };
mend.MEND_CONFIG.actionPauseMs = 0;

function tool(name, max, used, enchants = [{ name: 'mending', lvl: 1 }]) {
    return { name, maxDurability: max, durabilityUsed: used, enchants, count: 1 };
}

/** 假 BOT：slots 0–45，equip 會把東西搬到主手／副手／盔甲格（原本那格的東西換回去）。 */
function createBot(placed) {
    const slots = new Array(46).fill(null);
    for (const [slot, item] of Object.entries(placed)) slots[slot] = item;
    const bot = {
        quickBarSlot: 0,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
        equips: [],
        async equip(item, dest) {
            const from = slots.indexOf(item);
            const to = { hand: 36 + bot.quickBarSlot, 'off-hand': 45, head: 5, torso: 6, legs: 7, feet: 8 }[dest];
            [slots[from], slots[to]] = [slots[to], slots[from]];
            bot.equips.push([item.name, dest]);
        },
        async unequip() {}
    };
    return bot;
}

test('wornMending：只算有修補附魔、耐久不到一半的', () => {
    const bot = createBot({
        36: tool('diamond_pickaxe', 1561, 1000),            // 剩 36%：要修
        37: tool('diamond_sword', 1561, 100),               // 剩很多
        38: tool('iron_shovel', 250, 200, []),              // 沒附魔
        39: tool('shears', 238, 200, [{ name: 'minecraft:mending', lvl: 1 }]), // 帶 minecraft: 前綴也認
        5: tool('diamond_helmet', 363, 300)                 // 穿著的盔甲也算
    });
    assert.deepStrictEqual(mend.wornMending(bot).map((e) => e.name).sort(), ['diamond_helmet', 'diamond_pickaxe', 'shears']);
});

test('arrange：最磨損的兩樣拿到主手和副手、盔甲那格空著就穿上', async () => {
    const bot = createBot({
        36: { name: 'cooked_beef', count: 10 },
        10: tool('diamond_pickaxe', 1000, 900),
        11: tool('diamond_sword', 1000, 600),
        12: tool('diamond_axe', 1000, 100),
        13: tool('diamond_boots', 400, 300)
    });
    await mend.arrange(bot);
    const s = bot.inventory.slots;
    assert.strictEqual(s[8].name, 'diamond_boots');
    assert.strictEqual(s[36].name, 'diamond_pickaxe');
    assert.strictEqual(s[45].name, 'diamond_sword');
});

test('standAndMend：拿在手上的慢慢修好，修滿換下一樣，全部滿了就結束', async () => {
    const bot = createBot({ 10: tool('diamond_pickaxe', 100, 80), 11: tool('diamond_sword', 100, 90), 12: tool('bow', 100, 30) });
    const timer = setInterval(() => { // 模擬吸經驗：主手、副手各修 10
        for (const slot of [36, 45]) {
            const item = bot.inventory.slots[slot];
            if (item && item.durabilityUsed > 0) item.durabilityUsed = Math.max(0, item.durabilityUsed - 10);
        }
    }, 5);
    try {
        const result = await mend.standAndMend(bot, () => true, FAST);
        assert.strictEqual(result.ok, true);
        assert.ok(bot.inventory.slots.filter(Boolean).every((item) => item.durabilityUsed === 0));
    } finally {
        clearInterval(timer);
    }
});

test('standAndMend：耐久完全沒動就放棄；被傳走也停', async () => {
    const still = createBot({ 10: tool('diamond_pickaxe', 100, 80) });
    const r1 = await mend.standAndMend(still, () => true, FAST);
    assert.strictEqual(r1.ok, false);
    assert.match(r1.reason, /沒動/);

    const moved = createBot({ 10: tool('diamond_pickaxe', 100, 80) });
    setTimeout(() => { moved.entity.position = new Vec3(500, 64, 0); }, 10);
    const r2 = await mend.standAndMend(moved, () => true, FAST);
    assert.strictEqual(r2.ok, false);
    assert.match(r2.reason, /傳走/);
});

test('swapInChest：箱子裡有同種、耐久比較好的才換，先放進去再拿出來', async () => {
    const slots = new Array(63).fill(null); // 27 格箱子 + 36 格背包
    slots[0] = tool('diamond_pickaxe', 100, 70, []);  // 剩 30%：比身上好但不到一半，不拿
    slots[1] = tool('diamond_pickaxe', 100, 10, []);  // 剩 90%：拿這把
    slots[30] = tool('diamond_pickaxe', 100, 80);     // 身上剩 20%
    slots[31] = tool('diamond_sword', 100, 90);       // 箱子沒有劍：不換
    const clicks = [];
    const bot = { clickWindow: async (slot, button, mode) => clicks.push([slot, mode]) };
    const swapped = await mend.swapInChest(bot, { slots, inventoryStart: 27, inventoryEnd: 63 });
    assert.deepStrictEqual(clicks, [[30, 1], [1, 1]]);
    assert.strictEqual(swapped.length, 1);
});

test('mendAfterTask：沒磨損不去；修不動就回裝備區換、30 分鐘內不再去', async () => {
    const saved = { MEND_REPAIR: config.MEND_REPAIR, WARP_BASE_COMMAND: config.WARP_BASE_COMMAND };
    const savedDeps = { ...mend.deps };
    config.MEND_REPAIR = { enabled: true, warp: '/warp zRU5H_2' };
    config.WARP_BASE_COMMAND = '/warp base';
    const warps = [];
    mend.deps.warp = async (bot, isActive, { command }) => { warps.push(command); return true; };
    mend.deps.findSupplyChest = () => ({ chest: {} });
    mend.deps.runChestTransaction = async (bot, chest, { work }) => { await work({ slots: new Array(63).fill(null), inventoryStart: 27, inventoryEnd: 63 }); return { ok: true }; };
    mend._state.gaveUpAt = 0;
    try {
        const fine = createBot({ 10: tool('diamond_pickaxe', 100, 10) });
        assert.strictEqual(await mend.mendAfterTask(fine, () => true, { timing: FAST }), 'none');
        assert.deepStrictEqual(warps, []);

        const worn = createBot({ 10: tool('diamond_pickaxe', 100, 80) });
        const notes = [];
        assert.strictEqual(await mend.mendAfterTask(worn, () => true, { timing: FAST, notify: (t) => notes.push(t) }), 'gave-up');
        assert.deepStrictEqual(warps, ['/warp zRU5H_2', '/warp base']);
        assert.strictEqual(notes.length, 1);

        assert.strictEqual(await mend.mendAfterTask(worn, () => true, { timing: FAST }), 'cooldown');
        assert.strictEqual(warps.length, 2);

        config.MEND_REPAIR = { enabled: false, warp: '/warp zRU5H_2' };
        assert.strictEqual(await mend.mendAfterTask(worn, () => true, { timing: FAST }), 'off');
    } finally {
        Object.assign(config, saved);
        Object.assign(mend.deps, savedDeps);
        mend._state.gaveUpAt = 0;
    }
});
