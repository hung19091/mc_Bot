const test = require('node:test');
const assert = require('node:assert');
const { findStored, storedList } = require('./fetch');

const ITEMS = {
    cobblestone: { pos: [0, 40, 0], zh: '鵝卵石' },
    cobbled_deepslate: { pos: [2, 40, 0], zh: '深板岩鵝卵石' },
    raw_iron: { pos: [4, 40, 0], zh: '鐵原礦' },
    iron_ore: { pos: [6, 40, 0], zh: '鐵礦' }
};

test('findStored：英文 ID、中文名完全一樣先；只有一個部分符合也行；好幾個要說；沒有要說', () => {
    assert.strictEqual(findStored(ITEMS, 'cobblestone').name, 'cobblestone');
    assert.strictEqual(findStored(ITEMS, 'minecraft:raw_iron').name, 'raw_iron');
    assert.strictEqual(findStored(ITEMS, '鵝卵石').name, 'cobblestone');   // 完全一樣，不會被「深板岩鵝卵石」搶走
    assert.strictEqual(findStored(ITEMS, '深板岩').name, 'cobbled_deepslate');
    assert.match(findStored(ITEMS, '鐵').error, /好幾種/);
    assert.match(findStored(ITEMS, '鑽石').error, /倉庫裡沒有/);
    assert.match(findStored(ITEMS, '  ').error, /沒有寫/);
});

test('storedList：控制台下拉選單用，照中文名排序', () => {
    const list = storedList({ items: ITEMS });
    assert.strictEqual(list.length, 4);
    assert.deepStrictEqual(list.find((x) => x.id === 'raw_iron'), { id: 'raw_iron', zh: '鐵原礦' });
    assert.deepStrictEqual(storedList({}), []);
});

test('guideTarget：拉「另一個」帳號——HIRO_NAGA 帶路拉主人，主人帳號當 BOT 帶路拉 HIRO_NAGA，第三人不拉', () => {
    const { guideTarget } = require('./fetch');
    const cfg = { MY_MASTER_ID: 'HIRO_QQX', BOTS: [{ username: 'HIRO_NAGA' }, { username: 'HIRO_QQX' }] };
    assert.strictEqual(guideTarget('HIRO_NAGA', cfg), 'HIRO_QQX');
    assert.strictEqual(guideTarget('HIRO_QQX', cfg), 'HIRO_NAGA');
    assert.strictEqual(guideTarget('hiro_qqx', cfg), 'HIRO_NAGA');
    assert.strictEqual(guideTarget('HIRO_QQX', { MY_MASTER_ID: 'HIRO_QQX', BOTS: [{ username: 'HIRO_QQX' }] }), null);
});

test('取物等主人：主人一出現在旁邊（entitySpawn）就算到了，不用等輪詢', async () => {
    const { EventEmitter } = require('events');
    const { Vec3 } = require('vec3');
    const fetchModule = require('./fetch');
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(0, 40, 0) };
    bot.players = {};
    const started = Date.now();
    setTimeout(() => {
        const entity = { username: 'HIRO_QQX', position: new Vec3(0.5, 40, 0.5) };
        bot.players.HIRO_QQX = { entity };
        bot.emit('entitySpawn', entity);
    }, 30);
    const result = await fetchModule.waitForMaster(bot, 'HIRO_QQX', () => true);
    assert.deepStrictEqual(result, { ok: true });
    assert.ok(Date.now() - started < 1000);
    assert.strictEqual(bot.listenerCount('entityMoved'), 0); // 用完拿掉監聽
});
