// 形狀會變的方塊（樓梯、半磚、門、地板門、燈籠…）：用照原版規則回應的假伺服器放，放出來的狀態要跟藍圖一樣。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const shaped = require('./shapedBlock');
const wrongBlocks = require('./wrongBlocks');
const { planJob } = require('./jobs');
const { isBuildable, shapedKind } = require('./blockNames');

const key = (p) => `${p.x},${p.y},${p.z}`;
const AIR = { name: 'air', boundingBox: 'empty' };
const STONE = { name: 'stone', boundingBox: 'block' };
const block = (name, props = {}) => ({ name, boundingBox: 'block', getProperties: () => props });
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };

function facingOf(yaw) {
    const names = ['north', 'west', 'south', 'east'];
    return names[((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4];
}

/** 原版 getStateForPlacement：click 是點的那一格裡的位置，replacing 是點空氣那格本身。 */
function vanillaState(name, { yaw, pitch, face, click, replacing }) {
    const facing = facingOf(yaw);
    const looking = pitch > 0.8 ? 'up' : pitch < -0.8 ? 'down' : facing;
    const upper = face.y < 0 || (face.y === 0 && click.y > 0.5);
    switch (shapedKind(name)) {
        case 'stairs': return { facing, half: upper ? 'top' : 'bottom', shape: 'straight' };
        case 'slab': return { type: upper ? 'top' : 'bottom' };
        case 'gate': return { facing, open: false };
        case 'trapdoor':
            assert.ok(replacing || face.y !== 0);
            return { facing: OPPOSITE[facing], half: face.y > 0 ? 'bottom' : 'top', open: false };
        case 'door': {
            const right = { north: click.x > 0.5, south: click.x < 0.5, east: click.z > 0.5, west: click.z < 0.5 }[facing];
            return { facing, hinge: right ? 'right' : 'left', half: 'lower', open: false };
        }
        case 'lantern': return { hanging: replacing ? looking === 'up' : face.y < 0 };
        case 'barrel': return { facing: OPPOSITE[looking], open: false };
        case 'chain': return { axis: face.y ? 'y' : face.x ? 'x' : 'z' };
        default: return {};
    }
}

/** airPlace: false 模擬不准隔空放的伺服器。 */
function fakeBot(world = {}, items = [], { airPlace = true } = {}) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        world, items, heldItem: null, clicks: 0, sneaking: false,
        entity: { position: new Vec3(0.5, 0, 2.5), yaw: 0, pitch: 0 },
        inventory: { items: () => bot.items },
        blockAt: (pos) => ({ ...(world[key(pos)] || AIR), position: pos }),
        equip: async (item) => { bot.heldItem = item; },
        look: async (yaw, pitch) => { Object.assign(bot.entity, { yaw, pitch }); },
        setControlState: (control, on) => { if (control === 'sneak') bot.sneaking = on; },
        _genericPlace: async (ref, face, { delta, forceLook }) => {
            assert.strictEqual(forceLook, 'ignore');
            bot.clicks += 1;
            const name = bot.heldItem.name;
            const clicked = world[key(ref.position)] || AIR;
            if (clicked.name === name && shapedKind(name) === 'slab') {
                const { type } = clicked.getProperties();
                if ((type === 'bottom' && face.y > 0) || (type === 'top' && face.y < 0)) world[key(ref.position)] = block(name, { type: 'double' });
                return;
            }
            const replacing = clicked === AIR;
            if (replacing && !airPlace) return;
            if (!replacing) assert.ok(bot.sneaking, '點旁邊的方塊要蹲著');
            const pos = replacing ? ref.position : ref.position.plus(face);
            world[key(pos)] = block(name, vanillaState(name, { yaw: bot.entity.yaw, pitch: bot.entity.pitch, face, click: delta, replacing }));
        },
        activateBlock: async (b) => {
            const props = b.getProperties();
            world[key(b.position)] = block(b.name, { ...props, open: !props.open });
        }
    });
    const timer = setInterval(() => bot.emit('physicsTick'), 1);
    bot.close = () => clearInterval(timer);
    return bot;
}

const blueprint = (cells) => ({ blocks: new Map(cells.map((c) => [key(c.pos), { props: {}, ...c }])), max: new Vec3(0, 10, 0), counts: {} });

const FACINGS = ['north', 'south', 'east', 'west'];
const CASES = [
    ...FACINGS.flatMap((facing) => ['top', 'bottom'].map((half) => ['oak_stairs', { facing, half, shape: 'outer_left' }])),
    ...['top', 'bottom', 'double'].map((type) => ['stone_brick_slab', { type }]),
    ...FACINGS.flatMap((facing) => ['left', 'right'].map((hinge) => ['spruce_door', { facing, hinge, half: 'lower', open: 'false' }])),
    ...FACINGS.flatMap((facing) => ['top', 'bottom'].map((half) => ['spruce_trapdoor', { facing, half, open: 'true' }])),
    ...FACINGS.map((facing) => ['oak_fence_gate', { facing, open: 'false' }]),
    ...['true', 'false'].map((hanging) => ['lantern', { hanging }]),
    ...[...FACINGS, 'up', 'down'].map((facing) => ['barrel', { facing, open: 'false' }]),
    ...['x', 'y', 'z'].map((axis) => ['chain', { axis }]),
    ['oak_fence', { north: 'true' }], ['white_stained_glass_pane', {}], ['cobblestone_wall', {}], ['cherry_leaves', { persistent: 'true' }], ['grass_block', { snowy: 'false' }]
];

test('每種方向、上下半、門軸、吊掛：隔空放出來跟藍圖一樣', async () => {
    const pos = new Vec3(0, 1, 0);
    for (const [name, props] of CASES) {
        assert.ok(isBuildable(name), name);
        const bot = fakeBot({ '0,0,0': STONE, '0,2,0': STONE }, [{ name, count: 2 }]);
        try {
            const bp = blueprint([{ pos, name, props }]);
            const job = planJob(bot, bp, { block: name });
            assert.strictEqual(job.placeLeft, 1, name);
            const result = await job.buildOne(bot, job.pool[0], () => true);
            const what = `${name} ${JSON.stringify(props)}`;
            assert.ok(result.ok, `${what}：${result.reason}`);
            assert.match(result.text, /^ 隔空放/, what);
            assert.doesNotMatch(result.text, /⚠️/, what);
            assert.strictEqual(planJob(bot, bp, { block: name }).done, 1, what);
            assert.strictEqual(wrongBlocks.surveyWrongBlocks(bot, bp).wrong.length, 0, what);
        } finally {
            bot.close();
        }
    }
});

test('伺服器不准隔空放：蹲著點上下左右的方塊，狀態一樣對', async () => {
    const wait = shaped.SHAPED_CONFIG.placeWaitMs;
    shaped.SHAPED_CONFIG.placeWaitMs = 20;
    const pos = new Vec3(0, 1, 0);
    const lookOnly = new Set(['chain']); // 鎖鏈橫的要旁邊有方塊，另外的情況不測
    try {
        for (const [name, props] of CASES.filter(([n]) => !lookOnly.has(n))) {
            const bot = fakeBot({ '0,0,0': STONE, '0,2,0': STONE }, [{ name, count: 2 }], { airPlace: false });
            try {
                const target = { pos, name, props };
                const result = await shaped.placeShaped(bot, target);
                assert.deepStrictEqual(result, { ok: true, method: 'neighbour' }, `${name} ${JSON.stringify(props)}`);
                if (shaped.needsToggle(bot, target)) assert.ok((await shaped.toggleOpen(bot, target)).ok);
                assert.strictEqual(shaped.describeShapedProblem(bot, target), '', `${name} ${JSON.stringify(props)}`);
                assert.strictEqual(bot.sneaking, false);
            } finally {
                bot.close();
            }
        }
        // 只有側面有方塊的上半樓梯：點側面的上半部
        const side = fakeBot({ '1,1,0': STONE }, [{ name: 'oak_stairs', count: 1 }], { airPlace: false });
        try {
            const target = { pos, name: 'oak_stairs', props: { facing: 'east', half: 'top' } };
            assert.ok((await shaped.placeShaped(side, target)).ok);
            assert.strictEqual(shaped.describeShapedProblem(side, target), '');
        } finally {
            side.close();
        }
        // 半磚不點別的半磚（會疊成雙層）
        const slabs = fakeBot({ '1,1,0': block('stone_brick_slab', { type: 'bottom' }) }, [{ name: 'stone_brick_slab', count: 1 }], { airPlace: false });
        try {
            assert.strictEqual((await shaped.placeShaped(slabs, { pos, name: 'stone_brick_slab', props: { type: 'bottom' } })).ok, false);
            assert.strictEqual(slabs.clicks, 1);
        } finally {
            slabs.close();
        }
    } finally {
        shaped.SHAPED_CONFIG.placeWaitMs = wait;
    }
});

test('現場比對：門只算下半、燈籠等上面蓋好、方向錯列出來、只差打開的去右鍵、泥土當作草地', () => {
    const at = (x, y = 1) => new Vec3(x, y, 0);
    const door = { facing: 'north', hinge: 'left', open: 'false' };
    const bp = blueprint([
        { pos: at(0), name: 'oak_door', props: { ...door, half: 'lower' } },
        { pos: at(0, 2), name: 'oak_door', props: { ...door, half: 'upper' } },
        { pos: at(1), name: 'lantern', props: { hanging: 'true' } },
        { pos: at(2), name: 'oak_stairs', props: { facing: 'east', half: 'bottom', shape: 'straight' } },
        { pos: at(3), name: 'oak_trapdoor', props: { facing: 'east', half: 'top', open: 'true' } },
        { pos: at(4), name: 'grass_block', props: { snowy: 'false' } },
        { pos: at(5), name: 'oak_slab', props: { type: 'double' } }
    ]);
    const bot = fakeBot({
        '0,0,0': STONE,
        '2,1,0': block('oak_stairs', { facing: 'west', half: 'bottom', shape: 'inner_left' }),
        '3,1,0': block('oak_trapdoor', { facing: 'east', half: 'top', open: false }),
        '4,1,0': block('dirt'),
        '5,1,0': block('oak_slab', { type: 'bottom' })
    });
    try {
        const count = (name) => {
            const s = shaped.surveyShaped(bot, bp, name);
            return [s.total, s.ok.length, s.toggle.length, s.wrongState.length, s.placeable.length, s.noBase.length, s.blocked.length];
        };
        assert.deepStrictEqual(count('oak_door'), [1, 0, 0, 0, 1, 0, 0]);
        assert.deepStrictEqual(count('lantern'), [1, 0, 0, 0, 0, 1, 0]);
        assert.deepStrictEqual(count('oak_stairs'), [1, 0, 0, 1, 0, 0, 0]);
        assert.deepStrictEqual(count('oak_trapdoor'), [1, 0, 1, 0, 0, 0, 0]);
        assert.deepStrictEqual(count('grass_block'), [1, 1, 0, 0, 0, 0, 0]);
        assert.deepStrictEqual(count('oak_slab'), [1, 0, 0, 0, 1, 0, 0]); // 已經有一層，再補一層
        assert.strictEqual(planJob(bot, bp, { block: 'oak_trapdoor' }).pool[0].action, 'tune');
        const wrong = wrongBlocks.surveyWrongBlocks(bot, bp).wrong.map((w) => key(w.pos));
        assert.ok(wrong.includes('2,1,0') && !wrong.includes('4,1,0'));
        const shortage = wrongBlocks.surveyShortage(bot, bp).list;
        assert.strictEqual(shortage.find((e) => e.block === 'oak_door').missing, 1); // 一扇門一個物品
        assert.ok(!shortage.some((e) => e.block === 'grass_block'));
    } finally {
        bot.close();
    }
});

test('開工前比對只看現場有方塊的格子：蓋到一半不會被當成位置對錯，方塊大多不同才算', () => {
    const { surveyAlignment } = require('./survey');
    const cells = Array.from({ length: 100 }, (_, x) => ({ pos: new Vec3(x, 0, 0), name: 'stone' }));
    const world = Object.fromEntries(cells.slice(0, 30).map((c) => [key(c.pos), STONE]));
    world['40,0,0'] = block('dirt');
    const bot = fakeBot(world);
    try {
        assert.deepStrictEqual(surveyAlignment(bot, blueprint(cells)), { checked: 100, matched: 30, occupied: 31, unloaded: 0 });
    } finally {
        bot.close();
    }
});
