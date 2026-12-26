// 靠著別的方塊放的方塊（火把、鐵軌、梯子、拉桿、按鈕、箱子）、比較器、其他沒有方向的完整方塊（假 bot，不連伺服器）。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const attached = require('./attachedBlock');
const redstone = require('./redstoneBlock');
const wrongBlocks = require('./wrongBlocks');
const { planJob } = require('./jobs');
const { resolveBlockName, itemForBlock, displayName, isBuildable } = require('./blockNames');
require('../core/itemNames').setItemNames({}); // 方塊中文名稱不讀這台電腦的遊戲檔，測試結果跟有沒有裝遊戲無關

const key = (p) => `${p.x},${p.y},${p.z}`;
const STONE = { name: 'stone', boundingBox: 'block' };
const NOTE = { name: 'note_block', boundingBox: 'block' };
const state = (name, props, boundingBox = 'empty') => ({ name, boundingBox, getProperties: () => props });

function fakeBot(world = {}, items = []) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        world,
        items,
        heldItem: null,
        sneaks: [],
        entity: { position: new Vec3(0, 0, 0), yaw: 0, pitch: 0 },
        inventory: { items: () => bot.items },
        blockAt(pos) {
            const block = world[key(pos)] || { name: 'air', boundingBox: 'empty' };
            return { ...block, position: pos };
        },
        equip: async (item) => { bot.heldItem = item; },
        look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
        setControlState: (control, on) => { if (control === 'sneak') bot.sneaks.push(on); }
    });
    const timer = setInterval(() => bot.emit('physicsTick'), 1);
    bot.close = () => clearInterval(timer);
    return bot;
}

function fakeBlueprint(cells) {
    const blocks = new Map(cells.map((c) => [key(c.pos), { props: {}, ...c }]));
    return { blocks, max: new Vec3(0, 10, 0), counts: {} };
}

test('名稱：鐵軌、紅石火把、梯子、拉桿、按鈕、箱子、比較器認得中文；牆上的火把用火把物品；其他完整方塊用英文 ID 也會放', () => {
    assert.strictEqual(resolveBlockName('鐵軌'), 'rail');
    assert.strictEqual(resolveBlockName('紅石火把'), 'redstone_torch');
    assert.strictEqual(resolveBlockName('比較器'), 'comparator');
    assert.strictEqual(resolveBlockName('red_wool'), 'red_wool');
    assert.strictEqual(resolveBlockName('oak_button'), 'oak_button');
    assert.strictEqual(itemForBlock('redstone_wall_torch'), 'redstone_torch');
    assert.strictEqual(itemForBlock('wall_torch'), 'torch');
    assert.strictEqual(displayName('ladder'), '梯子');
    for (const id of ['rail', 'powered_rail', 'redstone_torch', 'redstone_wall_torch', 'ladder', 'lever', 'stone_button', 'oak_button', 'chest', 'comparator', 'red_wool', 'oak_log', 'white_concrete']) {
        assert.ok(isBuildable(id), `${id} 應該會放`);
    }
    for (const id of ['oak_wall_sign', 'oak_sign', 'potted_bamboo', 'red_bed']) {
        assert.ok(!isBuildable(id), `${id} 還不會放`);
    }
});

test('怎麼放：地上的點底下頂面、牆上的點撐它那格朝外的面、拉桿按鈕看 face、箱子隔空放並面向反方向', () => {
    const at = (name, props) => attached.mountFor({ name, props });
    const fmt = (m) => ({ support: m.support && key(m.support), face: key(m.face), look: m.look, air: m.air });
    assert.deepStrictEqual(fmt(at('rail', { shape: 'north_south' })), { support: '0,-1,0', face: '0,1,0', look: null, air: false });
    // 牆上的紅石火把朝東：貼在西邊那格的東面
    assert.deepStrictEqual(fmt(at('redstone_wall_torch', { facing: 'east' })), { support: '-1,0,0', face: '1,0,0', look: 'west', air: false });
    assert.deepStrictEqual(fmt(at('ladder', { facing: 'north' })), { support: '0,0,1', face: '0,0,-1', look: 'south', air: false });
    // 地上的拉桿：facing = 玩家面向；天花板的點上面那格的底面
    assert.deepStrictEqual(fmt(at('lever', { face: 'floor', facing: 'west' })), { support: '0,-1,0', face: '0,1,0', look: 'west', air: false });
    assert.deepStrictEqual(fmt(at('stone_button', { face: 'ceiling', facing: 'south' })), { support: '0,1,0', face: '0,-1,0', look: 'south', air: false });
    assert.deepStrictEqual(fmt(at('oak_button', { face: 'wall', facing: 'south' })), { support: '0,0,-1', face: '0,0,1', look: 'north', air: false });
    // 箱子正面朝北 → BOT 面向南
    assert.deepStrictEqual(fmt(at('chest', { facing: 'north', type: 'single' })), { support: null, face: '0,1,0', look: 'south', air: true });
});

test('現場比對：對的、方向／形狀不對、可以放、撐它的方塊還沒蓋、被佔住', () => {
    const cells = [
        { pos: new Vec3(0, 1, 0), name: 'rail', props: { shape: 'north_south', waterlogged: 'false' } }, // 對（waterlogged 不比）
        { pos: new Vec3(1, 1, 0), name: 'rail', props: { shape: 'east_west' } },                         // 形狀不對
        { pos: new Vec3(2, 1, 0), name: 'rail', props: { shape: 'north_south' } },                       // 可以放
        { pos: new Vec3(3, 5, 0), name: 'rail', props: { shape: 'north_south' } },                       // 底下是空氣
        { pos: new Vec3(4, 1, 0), name: 'rail', props: { shape: 'north_south' } }                        // 被石頭佔住
    ];
    const world = {};
    for (let x = 0; x <= 4; x++) world[`${x},0,0`] = STONE;
    world['0,1,0'] = state('rail', { shape: 'north_south', waterlogged: false });
    world['1,1,0'] = state('rail', { shape: 'north_south', waterlogged: false });
    world['4,1,0'] = STONE;
    const bot = fakeBot(world);
    try {
        const bp = fakeBlueprint(cells);
        const s = attached.surveyAttached(bot, bp, 'rail');
        assert.deepStrictEqual([s.ok.length, s.wrongState.length, s.placeable.length, s.noBase.length, s.blocked.length], [1, 1, 1, 1, 1]);
        assert.deepStrictEqual(s.wrongState[0].diffs, [{ key: 'shape', now: 'north_south', want: 'east_west' }]);
        const job = planJob(bot, bp, { block: 'rail' });
        assert.deepStrictEqual(job.pool.map((t) => key(t.pos)), ['2,1,0']);
        assert.match(job.label(job.pool[0]), /鐵軌 north_south/);
        assert.match(job.summary, /方向／形狀不對 1/);
        // bp wrong 也會列出形狀不對的
        const wrong = wrongBlocks.surveyWrongBlocks(bot, bp).wrong;
        assert.strictEqual(wrong.length, 2);
        assert.match(wrongBlocks.shortText(wrong.find((w) => w.state)), /\(1,1,0\)藍圖是鐵軌 shape=east_west（現在是 north_south）/);
    } finally {
        bot.close();
    }
});

test('放牆上的紅石火把：蹲著點撐它的音階盒朝外那面（不會變成調音），先面向牆', async () => {
    const pos = new Vec3(5, 1, 5);
    const bot = fakeBot({ '4,1,5': NOTE }, [{ name: 'redstone_torch', count: 10 }]);
    const calls = [];
    bot._genericPlace = async (ref, face, options) => {
        calls.push({ ref: key(ref.position), face: key(face), delta: key(options.delta), forceLook: options.forceLook, sneaking: bot.sneaks.at(-1) });
        bot.world[key(pos)] = state('redstone_wall_torch', { facing: 'east', lit: true });
    };
    try {
        const target = { pos, name: 'redstone_wall_torch', props: { facing: 'east', lit: 'true' } };
        const result = await attached.placeAttached(bot, target);
        assert.deepStrictEqual(result, { ok: true, method: 'support' });
        assert.deepStrictEqual(calls, [{ ref: '4,1,5', face: '1,0,0', delta: '1,0.5,0.5', forceLook: 'ignore', sneaking: true }]);
        assert.deepStrictEqual(bot.sneaks, [true, false]);     // 放完站起來
        assert.strictEqual(bot.entity.yaw, Math.PI / 2);      // 面向西（牆）
        assert.strictEqual(bot.heldItem.name, 'redstone_torch');
        assert.strictEqual(attached.describeAttachedProblem(bot, target), '');
    } finally {
        bot.close();
    }
});

test('放地上的拉桿：先面向 facing 再點底下頂面；撐它的方塊沒蓋、身上沒有就不放', async () => {
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,0,0': STONE }, [{ name: 'lever', count: 1 }]);
    bot._genericPlace = async (ref, face) => {
        assert.strictEqual(key(ref.position), '0,0,0');
        assert.strictEqual(key(face), '0,1,0');
        bot.world[key(pos)] = state('lever', { face: 'floor', facing: 'east', powered: false });
    };
    try {
        const result = await attached.placeAttached(bot, { pos, name: 'lever', props: { face: 'floor', facing: 'east', powered: 'false' } });
        assert.ok(result.ok);
        assert.strictEqual(bot.entity.yaw, -Math.PI / 2); // 面向東
        const noBase = await attached.placeAttached(bot, { pos: new Vec3(9, 9, 9), name: 'lever', props: { face: 'floor', facing: 'east' } });
        assert.match(noBase.reason, /還沒蓋/);
        bot.items = [];
        assert.match((await attached.placeAttached(bot, { pos, name: 'lever', props: { face: 'floor', facing: 'east' } })).reason, /身上沒有 lever/);
    } finally {
        bot.close();
    }
});

test('放箱子：面向反方向隔空放（不蹲，才會跟旁邊的箱子接成大箱子）；隔空沒反應才蹲著點底下', async () => {
    const config = { ...attached.ATTACHED_CONFIG };
    attached.ATTACHED_CONFIG.placeWaitMs = 30;
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,0,0': NOTE }, [{ name: 'chest', count: 1 }]);
    const calls = [];
    bot._genericPlace = async (ref, face) => {
        calls.push({ ref: key(ref.position), face: key(face), sneaking: bot.sneaks.at(-1) === true });
        if (calls.length === 2) bot.world[key(pos)] = state('chest', { facing: 'north', type: 'single' }, 'block');
    };
    try {
        const result = await attached.placeAttached(bot, { pos, name: 'chest', props: { facing: 'north', type: 'single' } });
        assert.deepStrictEqual(result, { ok: true, method: 'support' });
        assert.deepStrictEqual(calls, [
            { ref: '0,1,0', face: '0,1,0', sneaking: false },
            { ref: '0,0,0', face: '0,1,0', sneaking: true }
        ]);
        assert.strictEqual(bot.entity.yaw, Math.PI); // 箱子朝北 → BOT 面向南
    } finally {
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});

test('比較器：方向不對列出來、模式不對右鍵切換；放的時候跟中繼器一樣先轉向', async () => {
    const comparator = (facing, mode) => state('comparator', { facing, mode, powered: false }, 'block');
    const world = { '0,0,0': STONE, '1,0,0': STONE, '2,0,0': STONE, '3,0,0': STONE };
    world['0,1,0'] = comparator('north', 'compare');
    world['1,1,0'] = comparator('north', 'compare');
    world['2,1,0'] = comparator('south', 'compare');
    const cells = [
        { pos: new Vec3(0, 1, 0), name: 'comparator', props: { facing: 'north', mode: 'compare', powered: 'true' } }, // 對（powered 不比）
        { pos: new Vec3(1, 1, 0), name: 'comparator', props: { facing: 'north', mode: 'subtract' } },                 // 模式不對
        { pos: new Vec3(2, 1, 0), name: 'comparator', props: { facing: 'east', mode: 'compare' } },                   // 方向不對
        { pos: new Vec3(3, 1, 0), name: 'comparator', props: { facing: 'east', mode: 'compare' } }                    // 可以放
    ];
    const bot = fakeBot(world, [{ name: 'comparator', count: 3 }]);
    try {
        const bp = fakeBlueprint(cells);
        const s = redstone.surveyRedstone(bot, bp, 'comparator');
        assert.deepStrictEqual([s.ok.length, s.retune.length, s.wrongFacing.length, s.placeable.length], [1, 1, 1, 1]);
        const job = planJob(bot, bp, { block: 'comparator' });
        assert.deepStrictEqual(job.pool.map((t) => t.action), ['tune', 'place']);
        assert.match(job.label(job.pool[0]), /比較器 north subtract/);

        let clicks = 0;
        bot.activateBlock = async () => { clicks += 1; bot.world['1,1,0'] = comparator('north', 'subtract'); };
        const switched = await redstone.setComparatorMode(bot, new Vec3(1, 1, 0), 'subtract', () => true);
        assert.deepStrictEqual(switched, { ok: true, clicks: 1 });
        assert.strictEqual(clicks, 1);

        bot._genericPlace = async () => { bot.world['3,1,0'] = comparator('east', 'compare'); };
        const placed = await redstone.placeRedstone(bot, cells[3]);
        assert.ok(placed.ok);
        assert.strictEqual(bot.entity.yaw, Math.PI / 2); // 要朝東 → BOT 面向西
        assert.strictEqual(wrongBlocks.surveyWrongBlocks(bot, bp).wrong.length, 1); // 方向不對的那個
    } finally {
        bot.close();
    }
});

test('其他沒有方向的完整方塊（紅色羊毛）照簡單方塊放', () => {
    const bot = fakeBot({ '0,0,0': STONE });
    try {
        const bp = fakeBlueprint([{ pos: new Vec3(0, 1, 0), name: 'red_wool' }]);
        const job = planJob(bot, bp, { block: 'red_wool' });
        assert.strictEqual(job.placeLeft, 1);
        // 自己的名稱表沒有的方塊用遊戲的繁中名稱（測試固定名稱表，跟這台電腦有沒有裝遊戲無關）
        const itemNames = require('../core/itemNames');
        itemNames.setItemNames({ red_wool: '紅色羊毛' });
        try {
            assert.match(job.label(job.pool[0]), /紅色羊毛/);
            itemNames.setItemNames({});
            assert.match(job.label(job.pool[0]), /red_wool/); // 沒有中文名稱就是英文 ID
        } finally {
            itemNames.setItemNames({});
        }
    } finally {
        bot.close();
    }
});

test('材料站：火把的樣品可以是地上或牆上的火把，不是完整方塊的樣品也找地板上面那層', () => {
    const { findMaterialBox } = require('./materials');
    const box = { name: 'shulker_box', position: new Vec3(3, 45, 7) };
    const bot = {
        registry: { blocksByName: { redstone_torch: { id: 1, boundingBox: 'empty' }, redstone_wall_torch: { id: 2, boundingBox: 'empty' }, rail: { id: 3, boundingBox: 'empty' } } },
        entity: { position: new Vec3(0, 46, 0) },
        findBlocks: ({ matching }) => {
            const ids = [].concat(matching);
            if (ids.includes(2)) return [new Vec3(3, 41, 7)];       // 牆上的紅石火把在地板上面那層
            if (ids.includes(3)) return [new Vec3(3, 42, 7)];       // 太高，不算
            return [];
        },
        blockAt: (pos) => (pos.x === 3 && pos.y === 45 && pos.z === 7 ? box : { name: 'air' })
    };
    assert.strictEqual(findMaterialBox(bot, 'redstone_torch').box, box);
    assert.match(findMaterialBox(bot, 'rail').reason, /Y=40\/41 找不到 rail 樣品/);
});
