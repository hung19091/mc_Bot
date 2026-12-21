// 建築模式的小功能：調音次數、懸停位置、航道、安全模式、bp 參數、簡單方塊比對、材料站樣品、bp build。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { noteClicks } = require('./noteBlock');
const { canReachFrom, bodyOverlapsCell } = require('./hover');
const { splitMessage } = require('./buildCommands');
const { ensureSafeMode, readSafeModeReply } = require('./safeMode');

test('調音次數：往上數，超過 24 繞回 0', () => {
    assert.strictEqual(noteClicks(0, 12), 12);
    assert.strictEqual(noteClicks('5', '5'), 0);
    assert.strictEqual(noteClicks(20, 3), 8);
    assert.strictEqual(noteClicks(24, 0), 1);
});

test('懸停位置：搆得到、身體不擋住要放的那格', () => {
    const cell = new Vec3(10, 5, 10);
    assert.ok(bodyOverlapsCell(new Vec3(10.5, 5, 10.5), cell));
    assert.ok(bodyOverlapsCell(new Vec3(10.5, 4, 10.5), cell));
    assert.ok(!bodyOverlapsCell(new Vec3(10.5, 6, 10.5), cell));
    assert.ok(!bodyOverlapsCell(new Vec3(11.5, 5, 10.5), cell));
    assert.ok(canReachFrom(new Vec3(10.5, 6, 10.5), cell));
    assert.ok(!canReachFrom(new Vec3(16.5, 6, 10.5), cell));
});

test('長訊息切成幾段私訊', () => {
    assert.deepStrictEqual(splitMessage('a'.repeat(400), 180).map((s) => s.length), [180, 180, 40]);
});

/** 假 BOT：送 /csafe 時依序回覆 replies 裡的訊息。 */
function safeModeBot(replies) {
    const bot = new EventEmitter();
    bot.chats = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        const reply = replies.shift();
        if (reply) setImmediate(() => bot.emit('messagestr', reply, 'system'));
    };
    return bot;
}

test('安全模式：回覆已開啟就好；回覆已關閉就再送一次', async () => {
    assert.strictEqual(readSafeModeReply(['[領地] 領地安全模式已關閉']), 'off');
    assert.strictEqual(readSafeModeReply(['[領地] 領地安全模式已開啟']), 'on');
    assert.strictEqual(readSafeModeReply(['已關閉了別的東西']), null);

    const on = safeModeBot(['[領地] 領地安全模式已開啟']);
    assert.deepStrictEqual(await ensureSafeMode(on, () => true), { ok: true });
    assert.deepStrictEqual(on.chats, ['/csafe']);

    const off = safeModeBot(['[領地] 領地安全模式已關閉', '[領地] 領地安全模式已開啟']);
    assert.deepStrictEqual(await ensureSafeMode(off, () => true), { ok: true });
    assert.deepStrictEqual(off.chats, ['/csafe', '/csafe']);

    const stuck = safeModeBot(['[領地] 領地安全模式已關閉', '[領地] 領地安全模式已關閉']);
    assert.strictEqual((await ensureSafeMode(stuck, () => true)).ok, false);
});

test('航道留餘裕：貼著方塊邊緣的航道不選；起點本身不檢查', () => {
    const { isRouteRoomy, findBlocking } = require('./hover');
    const solid = new Set(['1,1,0']); // 一個實心方塊
    const bot = {
        blockAt: (pos) => ({ name: solid.has(`${pos.x},${pos.y},${pos.z}`) ? 'stone' : 'air', boundingBox: solid.has(`${pos.x},${pos.y},${pos.z}`) ? 'block' : 'empty', position: pos })
    };
    // 沿 z=0.5 往 +x 飛，經過 x=1 那格 → 撞
    assert.ok(!isRouteRoomy(bot, new Vec3(-2.5, 1, 0.5), [new Vec3(3.5, 1, 0.5)]));
    // 沿 z=-0.35 飛：真實身體（半寬 0.3）碰不到 z≥0 那格，但只差 0.05 格，留餘裕就不選
    assert.strictEqual(findBlocking(bot, new Vec3(1.5, 1, -0.35)), null);
    assert.ok(!isRouteRoomy(bot, new Vec3(-2.5, 1, -0.35), [new Vec3(3.5, 1, -0.35)]));
    // 離遠一點就可以
    assert.ok(isRouteRoomy(bot, new Vec3(-2.5, 1, -0.6), [new Vec3(3.5, 1, -0.6)]));
    assert.deepStrictEqual(findBlocking(bot, new Vec3(1.5, 1, 0.5)).name, 'stone');
});

test('bp test 參數：方塊、個數、懸空順序不拘；沒寫個數是 5、沒寫方塊是音階盒', () => {
    const { parseTestArgs } = require('./buildCommands');
    assert.deepStrictEqual(parseTestArgs([]), { block: 'note_block', count: 5, onlyFloating: false });
    assert.deepStrictEqual(parseTestArgs(['沙子', '1']), { block: 'sand', count: 1, onlyFloating: false });
    assert.deepStrictEqual(parseTestArgs(['沙子']), { block: 'sand', count: 5, onlyFloating: false });
    assert.deepStrictEqual(parseTestArgs(['3', '懸空', '玻璃']), { block: 'glass', count: 3, onlyFloating: true });
    assert.deepStrictEqual(parseTestArgs(['5', '懸空']), { block: 'note_block', count: 5, onlyFloating: true });
    assert.deepStrictEqual(parseTestArgs(['hay_block', '2']).block, 'hay_block');
    assert.match(parseTestArgs(['鑽石']).error, /不認得/);
    assert.match(parseTestArgs(['0']).error, /個數/);
});

test('簡單方塊比對：沙子底下沒撐住不放；一般方塊可以懸空', () => {
    const { surveySimpleBlocks } = require('./simpleBlock');
    const t = (x, name) => ({ pos: new Vec3(x, 1, 0), name, props: {} });
    const blocks = new Map([['0,1,0', t(0, 'sand')], ['1,1,0', t(1, 'sand')], ['2,1,0', t(2, 'glass')], ['3,1,0', t(3, 'glass')], ['4,1,0', t(4, 'glass')]]);
    const bp = { blocks };
    const solid = { name: 'stone', boundingBox: 'block' };
    const air = { name: 'air', boundingBox: 'empty' };
    const world = {
        '0,0,0': solid,                              // 沙子底下有石頭 → 可以放
        '1,0,0': air,                                // 沙子懸空 → 會掉
        '2,0,0': air,                                // 玻璃懸空 → 可以
        '3,1,0': { name: 'glass', boundingBox: 'block' }, // 已經有
        '4,1,0': { name: 'dirt', boundingBox: 'block' }   // 被佔住
    };
    const bot = { blockAt: (pos) => world[`${pos.x},${pos.y},${pos.z}`] || air };
    const sand = surveySimpleBlocks(bot, bp, 'sand');
    assert.deepStrictEqual(sand.placeable.map((x) => x.pos.x), [0]);
    assert.deepStrictEqual(sand.unsupported.map((x) => x.pos.x), [1]);
    const glass = surveySimpleBlocks(bot, bp, 'glass');
    assert.deepStrictEqual(glass.floating.map((x) => x.pos.x), [2]);
    assert.deepStrictEqual(glass.ok.map((x) => x.pos.x), [3]);
    assert.deepStrictEqual(glass.blocked.map((x) => x.pos.x), [4]);
});

test('走路目標：站的那格搆得到、又不擋住要放的格子才算到', () => {
    const { GoalReachCell } = require('./hover');
    const goal = new GoalReachCell(new Vec3(10, 5, 10));
    assert.ok(goal.isEnd(new Vec3(10, 6, 10)));   // 站在正上方
    assert.ok(goal.isEnd(new Vec3(12, 5, 10)));   // 旁邊兩格
    assert.ok(!goal.isEnd(new Vec3(10, 5, 10)));  // 站在那格裡面
    assert.ok(!goal.isEnd(new Vec3(17, 5, 10)));  // 太遠
});

test('材料站：紅石用地上的紅石粉找（地板上面那層也算），界伏盒在同一個 x、z 的 Y=45', () => {
    const { findMaterialBox } = require('./materials');
    const box = { name: 'red_shulker_box', position: new Vec3(3, 45, 7) };
    const bot = {
        registry: { blocksByName: { redstone_wire: { id: 99 }, note_block: { id: 98 } } },
        entity: { position: new Vec3(0, 46, 0) },
        findBlocks: ({ matching }) => (matching === 99 ? [new Vec3(3, 41, 7), new Vec3(9, 44, 9)] : []),
        blockAt: (pos) => (pos.x === 3 && pos.y === 45 && pos.z === 7 ? box : { name: 'air' })
    };
    assert.strictEqual(findMaterialBox(bot, 'redstone').box, box);
    assert.match(findMaterialBox(bot, 'note_block').reason, /找不到/);
});

test('bp build：只支援音階盒；bp 音階盒 等於全部蓋', async () => {
    const buildMode = require('./buildMode');
    const { handleBuildCommand } = require('./buildCommands');
    const saved = buildMode.startBuild;
    const started = [];
    buildMode.startBuild = (bot, options) => { started.push(options.block); return true; };
    try {
        const replies = [];
        const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => replies.push('stopOthers') };
        await handleBuildCommand({}, 'build 沙子', hooks);
        assert.deepStrictEqual(started, []);
        assert.match(replies.pop(), /只支援音階盒/);
        await handleBuildCommand({}, '音階盒', hooks);
        await handleBuildCommand({}, 'build', hooks);
        assert.deepStrictEqual(started, ['note_block', 'note_block']);
        assert.ok(replies.includes('stopOthers'));
    } finally {
        buildMode.startBuild = saved;
    }
});
