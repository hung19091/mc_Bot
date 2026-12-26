const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const { installAutoEat, needsFood, busyReason } = require('./autoEat');

const SETTINGS = { enabled: true, hungry: 14, hurtFood: 18, restockBelow: 16 };
const TIMING = { checkMs: 60000, urgentFood: 6, failCooldownMs: 50, fullHealth: 20, restockTarget: 64 };

function createBot({ items = [{ name: 'cooked_beef', type: 7, count: 10 }, { name: 'diamond_pickaxe', type: 3, count: 1 }], food = 10, health = 20, held = 'diamond_pickaxe' } = {}) {
    const bot = new EventEmitter();
    const inventory = items.map((item) => ({ ...item }));
    Object.assign(bot, {
        entity: {},
        food,
        health,
        currentWindow: null,
        usingHeldItem: false,
        targetDigBlock: null,
        registry: { foodsByName: { cooked_beef: { foodPoints: 8 }, rotten_flesh: { foodPoints: 4 } } },
        heldItem: inventory.find((item) => item.name === held) || null,
        inventory: { items: () => inventory.filter((item) => item.count > 0) },
        equips: [],
        async equip(item) { this.equips.push(item.name); this.heldItem = item; },
        async consume() {
            const item = this.heldItem;
            item.count -= 1;
            this.food = Math.min(20, this.food + 8);
        },
        chat() {}
    });
    return bot;
}

test('needsFood：飽食度 ≤ hungry，或受傷時 < hurtFood', () => {
    assert.strictEqual(needsFood({ food: 14, health: 20 }, SETTINGS, TIMING), true);
    assert.strictEqual(needsFood({ food: 15, health: 20 }, SETTINGS, TIMING), false);
    assert.strictEqual(needsFood({ food: 17, health: 12 }, SETTINGS, TIMING), true);
    assert.strictEqual(needsFood({ food: 18, health: 12 }, SETTINGS, TIMING), false);
    assert.strictEqual(needsFood({ food: undefined, health: 12 }, SETTINGS, TIMING), false);
});

test('busyReason：開箱子、用東西時等；挖方塊時等到太餓為止', () => {
    assert.ok(busyReason({ currentWindow: {}, food: 2 }, TIMING));
    assert.ok(busyReason({ usingHeldItem: true, food: 2 }, TIMING));
    assert.ok(busyReason({ targetDigBlock: {}, food: 10 }, TIMING));
    assert.strictEqual(busyReason({ targetDigBlock: {}, food: 6 }, TIMING), null);
    assert.strictEqual(busyReason({ food: 10 }, TIMING), null);
});

test('餓了就吃，吃完換回原本拿的鎬子', async () => {
    const bot = createBot({ food: 10 });
    const eater = installAutoEat(bot, {}, { settings: SETTINGS, timing: TIMING });
    try {
        assert.strictEqual(await eater.check(), true);
        assert.strictEqual(bot.food, 18);
        assert.deepStrictEqual(bot.equips, ['cooked_beef', 'diamond_pickaxe']);
        assert.strictEqual(bot.heldItem.name, 'diamond_pickaxe');
    } finally {
        eater.remove();
    }
});

test('不餓、canEat 回 false（挖土模式、受傷撤退）、開著箱子時都不吃', async () => {
    const full = createBot({ food: 20 });
    const a = installAutoEat(full, {}, { settings: SETTINGS, timing: TIMING });
    const mining = createBot({ food: 5 });
    const b = installAutoEat(mining, { canEat: () => false }, { settings: SETTINGS, timing: TIMING });
    const window = createBot({ food: 5 });
    window.currentWindow = {};
    const c = installAutoEat(window, {}, { settings: SETTINGS, timing: TIMING });
    try {
        assert.strictEqual(await a.check(), false);
        assert.strictEqual(await b.check(), false);
        assert.strictEqual(await c.check(), false);
        assert.deepStrictEqual([...full.equips, ...mining.equips, ...window.equips], []);
    } finally {
        a.remove(); b.remove(); c.remove();
    }
});

test('身上沒吃的（只有腐肉）只私訊主人一次', async () => {
    const bot = createBot({ items: [{ name: 'rotten_flesh', type: 9, count: 5 }], food: 4, held: null });
    const logged = [];
    const log = console.log;
    console.log = (...args) => logged.push(args.join(' '));
    const eater = installAutoEat(bot, {}, { settings: SETTINGS, timing: TIMING });
    try {
        assert.strictEqual(await eater.check(), false);
        assert.strictEqual(await eater.check(), false);
    } finally {
        console.log = log;
        eater.remove();
    }
    assert.strictEqual(bot.equips.length, 0);
    assert.strictEqual(logged.filter((text) => text.includes('[自動吃飯] 肚子餓了')).length, 1);
});

test('吃失敗等冷卻再試；掉血事件也會觸發檢查', async () => {
    const bot = createBot({ food: 10 });
    let fail = true;
    const consume = bot.consume.bind(bot);
    bot.consume = async () => { if (fail) throw new Error('Consuming cancelled'); return consume(); };
    const eater = installAutoEat(bot, {}, { settings: SETTINGS, timing: TIMING });
    try {
        assert.strictEqual(await eater.check(), false);
        fail = false;
        assert.strictEqual(await eater.check(), false); // 冷卻中
        await new Promise((resolve) => setTimeout(resolve, 60));
        bot.emit('health');
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.strictEqual(bot.food, 18);
    } finally {
        eater.remove();
    }
});

test('吃到一半被打斷（飽食度沒漲）當成失敗，不印「吃了」，冷卻後再試；吃的時候 isEatingNow 是 true（定點擊殺、光環會等）', async () => {
    const { isEatingNow } = require('./autoEat');
    const bot = createBot({ food: 10 });
    let seenEating = false;
    bot.consume = async () => { seenEating = isEatingNow(); }; // 被換掉武器打斷：牛排沒吃下去
    const logs = [];
    const log = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    const eater = installAutoEat(bot, {}, { settings: SETTINGS, timing: TIMING });
    try {
        assert.strictEqual(await eater.check(), false);
    } finally {
        console.log = log;
        eater.remove();
    }
    assert.ok(seenEating);
    assert.ok(!isEatingNow());
    assert.ok(!logs.some((t) => t.includes('吃了')));
    assert.ok(logs.some((t) => /吃完飽食度沒變/.test(t)));
});
