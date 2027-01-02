// 靠著別的方塊放的方塊（火把、鐵軌、梯子、拉桿、按鈕、箱子）、比較器、其他沒有方向的完整方塊（假 bot，不連伺服器）。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const attached = require('./attachedBlock');
const redstone = require('./redstoneBlock');
const wrongBlocks = require('./wrongBlocks');
const { planJob } = require('./jobs');
const { resolveBlockName, itemForBlock, displayName, isBuildable, isCreativeOnly } = require('./blockNames');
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
    for (const id of ['potted_bamboo', 'red_bed', 'oak_hanging_sign']) {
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

test('材料站：展示框當樣品（框裡放光源，盒子在正上方或框掛在盒子上）；樣品方塊挑上面真的有界伏盒的那格', () => {
    const { findMaterialBox, frameItemName } = require('./materials');
    const shulker = (pos) => ({ name: 'shulker_box', position: pos });
    const boxes = { '5,45,5': shulker(new Vec3(5, 45, 5)), '9,45,9': shulker(new Vec3(9, 45, 9)), '12,41,3': shulker(new Vec3(12, 41, 3)) };
    const frame = (x, y, z, itemId) => ({ name: 'item_frame', position: new Vec3(x + 0.5, y + 0.03, z + 0.5), metadata: { 8: { present: true, itemId, itemCount: 1 } } });
    const bot = {
        registry: { blocksByName: { light: { id: 10, boundingBox: 'empty' } }, items: { 7: { name: 'light' }, 8: { name: 'stone' } } },
        entity: { position: new Vec3(0, 46, 0) },
        entities: {},
        findBlocks: () => [new Vec3(1, 40, 1), new Vec3(2, 41, 2), new Vec3(9, 40, 9)], // 地板照明的光源比樣品近
        blockAt: (pos) => boxes[`${pos.x},${pos.y},${pos.z}`] || { name: 'air' }
    };
    assert.strictEqual(frameItemName(bot, frame(0, 0, 0, 7)), 'light');
    // 沒展示框：最近的兩格光源上面沒盒子，挑上面有盒子的 (9, 40, 9)
    assert.strictEqual(findMaterialBox(bot, 'light').box, boxes['9,45,9']);
    // 有展示框放光源：照展示框（盒子在正上方）
    bot.entities = { 1: frame(5, 40, 5, 7), 2: frame(1, 40, 1, 8) };
    assert.strictEqual(findMaterialBox(bot, 'light').box, boxes['5,45,5']);
    // 展示框掛在界伏盒側面
    bot.entities = { 1: frame(12, 41, 4, 7) };
    assert.strictEqual(findMaterialBox(bot, 'light').box, boxes['12,41,3']);
    // 全部都沒盒子：說上面都沒有界伏盒，建議光源改用展示框
    bot.entities = {};
    bot.blockAt = () => ({ name: 'air' });
    assert.match(findMaterialBox(bot, 'light').reason, /3 格 light 上面都沒有界伏盒.*改用展示框/);
});

test('漏斗、活塞、發射器、偵測器、合成器、牆上告示牌：認得中文、會放；活塞頭不用蓋', () => {
    assert.strictEqual(resolveBlockName('漏斗'), 'hopper');
    assert.strictEqual(resolveBlockName('黏性活塞'), 'sticky_piston');
    assert.strictEqual(resolveBlockName('偵測器'), 'observer');
    assert.strictEqual(resolveBlockName('合成器'), 'crafter');
    for (const id of ['hopper', 'piston', 'sticky_piston', 'dispenser', 'dropper', 'observer', 'crafter', 'oak_wall_sign', 'birch_wall_sign']) {
        assert.ok(isBuildable(id), `${id} 應該會放`);
    }
    assert.strictEqual(itemForBlock('oak_wall_sign'), 'oak_sign');
    assert.strictEqual(itemForBlock('hopper'), 'hopper');
});

test('怎麼放：活塞正面朝向 BOT（六個方向）、偵測器反過來、合成器看 orientation、漏斗看點哪一面', () => {
    const m = (name, props) => attached.mountFor({ name, props });
    // 活塞朝東：BOT 面向西、平視；朝上：低頭看；朝下：抬頭看
    assert.deepStrictEqual([m('piston', { facing: 'east' }).look, m('piston', { facing: 'east' }).pitch], ['west', 0]);
    assert.ok(m('sticky_piston', { facing: 'up' }).pitch < -1.4);
    assert.ok(m('dispenser', { facing: 'down' }).pitch > 1.4);
    assert.ok(m('piston', { facing: 'east' }).air);
    // 偵測器看南邊：BOT 面向南
    assert.strictEqual(m('observer', { facing: 'south' }).look, 'south');
    assert.ok(m('observer', { facing: 'down' }).pitch < -1.4);
    // 合成器正面朝東、頂面朝上：面向西平視；正面朝下、頂面朝北：抬頭，面向南
    assert.deepStrictEqual([m('crafter', { orientation: 'east_up' }).look, m('crafter', { orientation: 'east_up' }).pitch], ['west', 0]);
    const down = m('crafter', { orientation: 'down_north' });
    assert.deepStrictEqual([down.look, down.pitch > 1.4], ['south', true]);
    // 漏斗朝下：點頂面；朝西：告訴伺服器點的是東面（從西邊那格指向漏斗），沒反應改點西邊那格的東面
    assert.strictEqual(key(m('hopper', { facing: 'down' }).face), '0,1,0');
    const west = m('hopper', { facing: 'west' });
    assert.deepStrictEqual([key(west.face), key(west.fallback.support), key(west.fallback.face)], ['1,0,0', '-1,0,0', '1,0,0']);
});

test('放漏斗朝側面：隔空放沒反應就蹲著點它要送進去的那格；放活塞先轉向', async () => {
    const config = { ...attached.ATTACHED_CONFIG };
    attached.ATTACHED_CONFIG.placeWaitMs = 30;
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '-1,1,0': state('chest', { facing: 'north' }, 'block') }, [{ name: 'hopper', count: 1 }, { name: 'piston', count: 1 }]);
    const calls = [];
    bot._genericPlace = async (ref, face) => {
        calls.push({ ref: key(ref.position), face: key(face), sneaking: bot.sneaks.at(-1) === true });
        if (calls.length === 2) bot.world[key(pos)] = state('hopper', { facing: 'west' }, 'block');
        if (calls.length === 3) bot.world['0,2,0'] = state('piston', { facing: 'up' }, 'block');
    };
    try {
        assert.deepStrictEqual(await attached.placeAttached(bot, { pos, name: 'hopper', props: { facing: 'west' } }), { ok: true, method: 'support' });
        assert.deepStrictEqual(calls, [
            { ref: '0,1,0', face: '1,0,0', sneaking: false },  // 隔空放，告訴伺服器點東面 → 朝西
            { ref: '-1,1,0', face: '1,0,0', sneaking: true }   // 點西邊箱子的東面
        ]);
        const piston = await attached.placeAttached(bot, { pos: new Vec3(0, 2, 0), name: 'piston', props: { facing: 'up' } });
        assert.strictEqual(piston.ok, true);
        assert.ok(bot.entity.pitch < -1.4); // 朝上：低頭放
    } finally {
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});

test('立著的告示牌：會放（吊牌不會）、物品同名；屏障、光源照簡單方塊放，結構空位是生存拿不到的', () => {
    for (const id of ['oak_sign', 'spruce_sign', 'cherry_sign']) assert.ok(isBuildable(id), `${id} 應該會放`);
    assert.strictEqual(isBuildable('oak_hanging_sign'), false);
    assert.strictEqual(itemForBlock('oak_sign'), 'oak_sign');
    assert.ok(isCreativeOnly('structure_void'));
    assert.ok(!isCreativeOnly('barrier') && !isCreativeOnly('light'));
    assert.ok(isBuildable('barrier') && isBuildable('light'));
    assert.deepStrictEqual([resolveBlockName('屏障'), resolveBlockName('光源'), displayName('light')], ['barrier', 'light', '光源']);
    assert.strictEqual(isCreativeOnly('oak_sign'), false);
});

test('立著的告示牌怎麼轉：正面朝向 BOT，rotation 0（朝南）面向北、4（朝西）面向東、8（朝北）面向南、12（朝東）面向西', () => {
    const near = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-9;
    assert.ok(near(attached.yawForRotation(0), 0));
    assert.ok(near(attached.yawForRotation(4), -Math.PI / 2));
    assert.ok(near(attached.yawForRotation(8), Math.PI));
    assert.ok(near(attached.yawForRotation(12), Math.PI / 2));
    assert.ok(near(attached.yawForRotation(2), -Math.PI / 4)); // 西南：面向東北
    const m = attached.mountFor({ name: 'oak_sign', props: { rotation: '6' } });
    assert.deepStrictEqual([key(m.support), key(m.face), m.air], ['0,-1,0', '0,1,0', false]);
    assert.ok(near(m.yaw, -6 * Math.PI / 8));
});

test('立著的告示牌：先轉到藍圖的角度，蹲著點底下方塊的頂面放，照藍圖寫字；放歪了會說 rotation 不對', async () => {
    const config = { ...attached.ATTACHED_CONFIG };
    Object.assign(attached.ATTACHED_CONFIG, { placeWaitMs: 30, signWaitMs: 1 });
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,0,0': STONE }, [{ name: 'oak_sign', count: 1 }]);
    const signs = [];
    const calls = [];
    bot.updateSign = (block, text) => signs.push([key(block.position), text]);
    bot._genericPlace = async (ref, face) => {
        calls.push({ ref: key(ref.position), face: key(face), yaw: bot.entity.yaw, sneaking: bot.sneaks.at(-1) === true });
        bot.world[key(pos)] = state('oak_sign', { rotation: 4 }, 'empty');
    };
    try {
        const target = { pos, name: 'oak_sign', props: { rotation: '4' }, text: ['往東', '', '', ''] };
        assert.strictEqual((await attached.placeAttached(bot, target)).ok, true);
        assert.deepStrictEqual(calls.map((c) => [c.ref, c.face, c.sneaking]), [['0,0,0', '0,1,0', true]]);
        assert.ok(Math.abs(calls[0].yaw + Math.PI / 2) < 1e-9); // 朝西的告示牌：面向東放
        assert.deepStrictEqual(signs, [['0,1,0', '往東\n\n\n']]);
        assert.strictEqual(attached.describeAttachedProblem(bot, target), '');
        assert.match(attached.describeAttachedProblem(bot, { ...target, props: { rotation: '5' } }), /rotation 是 4，要 5/);
    } finally {
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});

test('通用規則：原本就會放的方塊，開著關著選到的放法完全一樣（只接手原本不會的）', () => {
    const blockNames = require('./blockNames');
    const reg = require('prismarine-registry')(require('../../config').BOT_OPTIONS.version);
    const snapshot = () => Object.fromEntries(reg.blocksArray.map((b) => {
        const info = blockNames.attachedInfo(b.name);
        return [b.name, [blockNames.isBuildable(b.name), info ? `${info.mount}:${info.item}` : null, blockNames.shapedKind(b.name), blockNames.isPlainFullBlock(b.name)]];
    }));
    const config = blockNames.GENERIC_CONFIG.enabled;
    try {
        blockNames.GENERIC_CONFIG.enabled = false;
        const before = snapshot();
        assert.strictEqual(blockNames.genericInfo('white_banner'), null);
        assert.strictEqual(isBuildable('white_banner'), false); // 關掉就回到「要你蓋」
        blockNames.GENERIC_CONFIG.enabled = true;
        const after = snapshot();
        let taken = 0;
        for (const [name, was] of Object.entries(before)) {
            if (was[0]) assert.deepStrictEqual(after[name], was, `${name} 原本就會放，放法不能變`);
            else if (after[name][0]) taken += 1;
        }
        assert.ok(taken > 100, `通用規則接手 ${taken} 種`);
    } finally {
        blockNames.GENERIC_CONFIG.enabled = config;
    }
});

test('通用規則：照狀態值配放法；鐵砧、營火、頭顱照原版例外轉；空氣、海草、界伏盒、按鈕不接', () => {
    const { genericInfo, GENERIC_CONFIG, markerBlocksFor } = require('./blockNames');
    const mount = (id) => (genericInfo(id) || {}).mount || null;
    assert.strictEqual(mount('stone_pressure_plate'), 'floor');
    assert.strictEqual(mount('redstone_lamp'), 'simple');
    assert.strictEqual(mount('white_banner'), 'standing');
    assert.strictEqual(mount('white_wall_banner'), 'wall');
    assert.strictEqual(itemForBlock('white_wall_banner'), 'white_banner');
    assert.strictEqual(itemForBlock('tube_coral_wall_fan'), 'tube_coral_fan');
    assert.strictEqual(mount('end_rod'), 'wall6');
    assert.strictEqual(mount('loom'), 'look');
    assert.strictEqual(mount('grindstone'), 'face');
    for (const id of ['air', 'seagrass', 'shulker_box', 'red_shulker_box', 'oak_button', 'oak_hanging_sign', 'red_bed', 'candle', 'command_block']) {
        assert.strictEqual(genericInfo(id), null, `${id} 不該用通用規則`);
    }
    assert.strictEqual(isBuildable('redstone_lamp'), true);
    assert.strictEqual(isBuildable('red_bed'), false);
    const m = (name, props) => attached.mountFor({ name, props });
    assert.strictEqual(m('loom', { facing: 'east' }).look, 'west');    // 正面朝向 BOT
    assert.strictEqual(m('anvil', { facing: 'east' }).look, 'north');  // 鐵砧：玩家面向順時針轉 90° = facing → 面向北
    assert.strictEqual(m('campfire', { facing: 'east' }).look, 'east'); // 營火：跟玩家面向一樣
    const rod = m('end_rod', { facing: 'west' });                        // 終界燭朝西：點東邊那格的西面
    assert.deepStrictEqual([key(rod.support), key(rod.face)], ['1,0,0', '-1,0,0']);
    const near = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-9;
    assert.ok(near(m('white_banner', { rotation: '0' }).yaw, 0));
    assert.ok(near(m('zombie_head', { rotation: '0' }).yaw, Math.PI)); // 頭顱差 180°
    assert.deepStrictEqual(markerBlocksFor('white_banner'), ['white_banner', 'white_wall_banner']);
    assert.deepStrictEqual(markerBlocksFor('oak_sign'), ['oak_sign', 'oak_wall_sign']);
    assert.deepStrictEqual(markerBlocksFor('stone'), ['stone']);
    const excluded = new Set(GENERIC_CONFIG.exclude);
    try {
        GENERIC_CONFIG.exclude.add('loom');
        assert.strictEqual(genericInfo('loom'), null); // 排除清單：只擋這種
    } finally {
        GENERIC_CONFIG.exclude = excluded;
    }
});

test('通用規則的方塊：放好、放歪、放不上都記 LOG', async () => {
    const jobs = require('./jobs');
    const config = { ...attached.ATTACHED_CONFIG };
    Object.assign(attached.ATTACHED_CONFIG, { placeWaitMs: 30 });
    const logs = [];
    const origLog = console.log;
    const bot = fakeBot({ '0,0,0': STONE }, [{ name: 'loom', count: 2 }]);
    bot.chat = () => { };
    bot.entity.position = new Vec3(2.5, 1, 0.5); // 站在旁邊、搆得到
    try {
        console.log = (text) => logs.push(String(text));
        bot._genericPlace = async () => { bot.world['0,1,0'] = state('loom', { facing: 'north' }, 'block'); };
        const result = await jobs.buildOneAttached(bot, { pos: new Vec3(0, 1, 0), name: 'loom', props: { facing: 'east' } }, () => true, {});
        assert.strictEqual(result.ok, true);
        assert.ok(logs.some((l) => l.includes('[建築][通用]') && l.includes('facing 是 north，要 east') && l.includes('規則 look')), logs.join('\n'));
        delete bot.world['0,1,0'];
        bot._genericPlace = async () => { };
        const failed = await jobs.buildOneAttached(bot, { pos: new Vec3(0, 1, 0), name: 'loom', props: { facing: 'east' } }, () => true, {});
        assert.strictEqual(failed.ok, false);
        assert.ok(logs.some((l) => l.startsWith('🧪❌ [建築][通用]') && l.includes('放不上')), logs.join('\n'));
    } finally {
        console.log = origLog;
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});

test('牆上的告示牌：點撐它的方塊（蹲著）放好，照藍圖寫字', async () => {
    const config = { ...attached.ATTACHED_CONFIG };
    Object.assign(attached.ATTACHED_CONFIG, { placeWaitMs: 30, signWaitMs: 1 });
    const pos = new Vec3(0, 1, 0);
    const bot = fakeBot({ '0,1,1': state('chest', { facing: 'north' }, 'block') }, [{ name: 'oak_sign', count: 1 }]);
    const signs = [];
    bot.updateSign = (block, text) => signs.push([key(block.position), text]);
    bot._genericPlace = async () => { bot.world[key(pos)] = state('oak_wall_sign', { facing: 'north' }, 'empty'); };
    try {
        const result = await attached.placeAttached(bot, { pos, name: 'oak_wall_sign', props: { facing: 'north' }, text: ['線', '滿的界伏盒', '放這裡', ''] });
        assert.strictEqual(result.ok, true);
        assert.deepStrictEqual(signs, [['0,1,0', '線\n滿的界伏盒\n放這裡\n']]);
    } finally {
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});

test('放東西前確認手上真的拿著：換手被伺服器退回就再換一次；告示牌沒字也送空白關掉編輯畫面', async () => {
    const config = { ...attached.ATTACHED_CONFIG };
    Object.assign(attached.ATTACHED_CONFIG, { placeWaitMs: 30, signWaitMs: 1 });
    const pos = new Vec3(0, 1, 0);
    Object.assign(require('./holdItem').HOLD_CONFIG, { retryMs: 1 });
    const bot = fakeBot({ '0,1,1': state('chest', { facing: 'north' }, 'block') }, [{ name: 'dispenser', count: 1 }, { name: 'oak_sign', count: 1 }]);
    let equips = 0;
    bot.equip = async (item) => { equips += 1; bot.heldItem = equips === 1 ? null : item; }; // 第一次被退回
    const signs = [];
    bot.updateSign = (block, text) => signs.push(text);
    bot._genericPlace = async (ref) => {
        if (key(ref.position) === '0,1,1') bot.world[key(pos)] = state('oak_wall_sign', { facing: 'north' });
        else bot.world['0,2,0'] = state('dispenser', { facing: 'north' }, 'block');
    };
    try {
        assert.strictEqual((await attached.placeAttached(bot, { pos: new Vec3(0, 2, 0), name: 'dispenser', props: { facing: 'north' } })).ok, true);
        assert.strictEqual(equips, 2);
        assert.strictEqual((await attached.placeAttached(bot, { pos, name: 'oak_wall_sign', props: { facing: 'north' } })).ok, true);
        assert.deepStrictEqual(signs, ['\n\n\n']);
    } finally {
        Object.assign(attached.ATTACHED_CONFIG, config);
        bot.close();
    }
});
