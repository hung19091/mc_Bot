// 建築模式的流程測試：放方塊、調音、材料站、到工地、全部蓋的一輪一輪、bp 指令。
// 都用假的 bot（只模擬用得到的方法），不連伺服器。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const config = require('../../config');
const noteBlock = require('./noteBlock');
const simpleBlock = require('./simpleBlock');
const materials = require('./materials');
const signChest = require('../mining/signChest');
const site = require('./site');
const safeMode = require('./safeMode');
const jobs = require('./jobs');
const buildMode = require('./buildMode');
const { handleBuildCommand } = require('./buildCommands');
require('../core/itemNames').setItemNames({}); // 方塊中文名稱不讀這台電腦的遊戲檔，測試結果跟有沒有裝遊戲無關

const key = (p) => `${p.x},${p.y},${p.z}`;

// 這裡的全部蓋都是假的：結束後不要排「回基地、自動開始任務模式」（那個在 masterCommands.test.js 測）
config.BUILD.AFTER_BUILD = null;

/** 暫時改掉物件上的幾個值，回傳還原函式。 */
function override(target, values) {
    const saved = {};
    for (const name of Object.keys(values)) saved[name] = target[name];
    Object.assign(target, values);
    return () => Object.assign(target, saved);
}

/** 假世界：world 是「座標 → 方塊」；沒寫的是空氣。 */
function worldBot(world = {}, items = []) {
    const bot = {
        world,
        items,
        heldItem: items[0] || null,
        chats: [],
        entity: { position: new Vec3(0, 0, 0) },
        inventory: {
            items: () => bot.items.filter((it) => it.count > 0),
            emptySlotCount: () => 36 - bot.items.length
        },
        registry: { itemsByName: { note_block: { id: 1, stackSize: 64 }, sand: { id: 2, stackSize: 64 } }, blocksByName: { note_block: { id: 10 } } },
        blockAt(pos) {
            const block = world[key(pos)] || { name: 'air', boundingBox: 'empty' };
            return { ...block, position: pos };
        },
        equip: async (item) => { bot.heldItem = item; },
        chat: (text) => bot.chats.push(text)
    };
    return bot;
}

const noteState = (note, instrument = 'banjo') => ({
    name: 'note_block',
    boundingBox: 'block',
    note,
    instrument,
    getProperties() { return { instrument: this.instrument, note: this.note, powered: false }; }
});

// ---------- 音階盒：放、調音 ----------

test('放音階盒：隔空放成功就不點底下', async () => {
    const pos = new Vec3(1, 2, 3);
    const bot = worldBot({}, [{ name: 'note_block', count: 5 }]);
    const clicked = [];
    bot._genericPlace = async (ref, face) => { clicked.push([key(ref.position), key(face)]); bot.world[key(pos)] = noteState(0); };
    bot.placeBlock = async () => { throw new Error('不該點底下'); };
    assert.deepStrictEqual(await noteBlock.placeNoteBlock(bot, pos), { ok: true, method: 'air' });
    assert.deepStrictEqual(clicked, [['1,2,3', '0,1,0']]); // 點的就是要放的那一格
});

test('放音階盒：隔空放沒反應就改點底下；身上沒有就不放', async () => {
    const restore = override(noteBlock.NOTE_CONFIG, { airPlaceWaitMs: 30 });
    try {
        const pos = new Vec3(1, 2, 3);
        const bot = worldBot({}, [{ name: 'note_block', count: 5 }]);
        bot._genericPlace = async () => { };
        bot.placeBlock = async (ref, face) => {
            assert.strictEqual(key(ref.position), '1,1,3');
            assert.strictEqual(key(face), '0,1,0');
            bot.world[key(pos)] = noteState(0);
        };
        assert.deepStrictEqual(await noteBlock.placeNoteBlock(bot, pos), { ok: true, method: 'base' });

        const empty = worldBot({}, []);
        assert.match((await noteBlock.placeNoteBlock(empty, pos)).reason, /沒有音階盒/);
    } finally {
        restore();
    }
});

test('調音：照目前音高算右鍵次數，超過 24 繞回 0', async () => {
    const restore = override(noteBlock.NOTE_CONFIG, { clickGapMs: 0, verifyTimeoutMs: 50 });
    try {
        const pos = new Vec3(0, 1, 0);
        const bot = worldBot({ '0,1,0': noteState(20) });
        bot.activateBlock = async () => { const b = bot.world['0,1,0']; b.note = (b.note + 1) % 25; };
        const result = await noteBlock.tuneNoteBlock(bot, pos, '3', () => true);
        assert.deepStrictEqual(result, { ok: true, clicks: 8 });
        assert.strictEqual(bot.world['0,1,0'].note, 3);
    } finally {
        restore();
    }
});

test('調音：伺服器漏掉幾下就重算再按；一直沒反應就回報失敗', async () => {
    const restore = override(noteBlock.NOTE_CONFIG, { clickGapMs: 0, verifyTimeoutMs: 30 });
    try {
        const pos = new Vec3(0, 1, 0);
        const bot = worldBot({ '0,1,0': noteState(0) });
        let clicks = 0;
        bot.activateBlock = async () => { clicks += 1; if (clicks !== 2) { const b = bot.world['0,1,0']; b.note = (b.note + 1) % 25; } };
        const result = await noteBlock.tuneNoteBlock(bot, pos, '5', () => true);
        assert.strictEqual(result.ok, true);
        assert.strictEqual(bot.world['0,1,0'].note, 5);
        assert.strictEqual(result.clicks, 6); // 第一輪按 5 下漏 1 下，第二輪補 1 下

        const deaf = worldBot({ '0,1,0': noteState(0) });
        deaf.activateBlock = async () => { };
        const failed = await noteBlock.tuneNoteBlock(deaf, pos, '2', () => true);
        assert.strictEqual(failed.ok, false);
        assert.match(failed.reason, /音高是 0，要 2/);
    } finally {
        restore();
    }
});

test('調音：停止後不再按', async () => {
    const bot = worldBot({ '0,1,0': noteState(0) });
    bot.activateBlock = async () => assert.fail('停止後不該按');
    const result = await noteBlock.tuneNoteBlock(bot, new Vec3(0, 1, 0), '7', () => false);
    assert.strictEqual(result.ok, false);
});

// ---------- 簡單方塊 ----------

test('簡單方塊：乾草捆依軸向點對應的面；隔空放沒反應改點旁邊的實心方塊', async () => {
    const restore = override(simpleBlock.SIMPLE_CONFIG, { placeWaitMs: 30 });
    try {
        const pos = new Vec3(5, 5, 5);
        const hay = { pos, name: 'hay_block', props: { axis: 'x' } };
        const bot = worldBot({}, [{ name: 'hay_block', count: 3 }]);
        const faces = [];
        bot._genericPlace = async (ref, face) => { faces.push(key(face)); bot.world[key(pos)] = { name: 'hay_block', boundingBox: 'block' }; };
        assert.deepStrictEqual(await simpleBlock.placeSimpleBlock(bot, hay), { ok: true, method: 'air' });
        assert.deepStrictEqual(faces, ['1,0,0']);

        const glass = { pos, name: 'glass', props: {} };
        const side = worldBot({ '6,5,5': { name: 'stone', boundingBox: 'block' } }, [{ name: 'glass', count: 3 }]);
        side._genericPlace = async () => { };
        side.placeBlock = async (ref, face) => {
            assert.strictEqual(key(ref.position), '6,5,5');
            assert.strictEqual(key(face), '-1,0,0'); // 點石頭朝向這格的那一面
            side.world[key(pos)] = { name: 'glass', boundingBox: 'block' };
        };
        assert.deepStrictEqual(await simpleBlock.placeSimpleBlock(side, glass), { ok: true, method: 'neighbour' });
    } finally {
        restore();
    }
});

test('光源：照簡單方塊隔空放；亮度跟藍圖不一樣就說材料站的光源亮度不對', async () => {
    const restore = override(simpleBlock.SIMPLE_CONFIG, { placeWaitMs: 30 });
    try {
        const pos = new Vec3(5, 5, 5);
        const light = { pos, name: 'light', props: { level: '15', waterlogged: 'false' } };
        const bot = worldBot({}, [{ name: 'light', count: 3 }]);
        bot._genericPlace = async () => { bot.world[key(pos)] = { name: 'light', boundingBox: 'empty', getProperties: () => ({ level: 15, waterlogged: false }) }; };
        assert.deepStrictEqual(await simpleBlock.placeSimpleBlock(bot, light), { ok: true, method: 'air' });
        assert.strictEqual(simpleBlock.describeStateProblem(bot, light), '');
        assert.match(simpleBlock.describeStateProblem(bot, { ...light, props: { level: '10' } }), /亮度是 15，要 10/);
    } finally {
        restore();
    }
});

test('光源亮度：手拿光源右鍵一下 -1、0 之後回到 15（實測），照差幾級按；按完讀伺服器回報的亮度', async () => {
    assert.strictEqual(simpleBlock.lightClicks(15, 15), 0);
    assert.strictEqual(simpleBlock.lightClicks(15, 14), 1);
    assert.strictEqual(simpleBlock.lightClicks(15, 10), 5);
    assert.strictEqual(simpleBlock.lightClicks(0, 15), 1);
    assert.strictEqual(simpleBlock.lightClicks('3', '5'), 14);
    const restore = override(simpleBlock.SIMPLE_CONFIG, { lightClickGapMs: 0, lightVerifyMs: 30 });
    try {
        const pos = new Vec3(5, 5, 5);
        let level = 15;
        const lightBlock = () => ({ name: 'light', boundingBox: 'empty', position: pos, getProperties: () => ({ level, waterlogged: false }) });
        const bot = worldBot({ '5,5,5': lightBlock() }, [{ name: 'light', count: 2 }]);
        let clicks = 0;
        bot.activateBlock = async () => { clicks += 1; level = (level + 15) % 16; bot.world[key(pos)] = lightBlock(); };
        const target = { pos, name: 'light', props: { level: '2' } };
        assert.strictEqual(simpleBlock.lightNeedsTune(bot, target), true);
        assert.strictEqual(simpleBlock.lightNeedsTune(bot, { pos, name: 'light', props: {} }), false); // 藍圖沒寫亮度不管
        assert.deepStrictEqual(await simpleBlock.setLightLevel(bot, pos, '2'), { ok: true, clicks: 13 });
        assert.strictEqual(level, 2);
        // 現場比對：亮度不對的列在 retune（不算已經有）
        level = 7;
        bot.world[key(pos)] = lightBlock();
        const survey = simpleBlock.surveySimpleBlocks(bot, { blocks: new Map([['5,5,5', target]]) }, 'light');
        assert.deepStrictEqual([survey.ok.length, survey.retune.length], [0, 1]);
        // 身上沒有光源就調不了
        const empty = worldBot({ '5,5,5': lightBlock() }, []);
        assert.strictEqual((await simpleBlock.setLightLevel(empty, pos, '2')).ok, false);
    } finally {
        restore();
    }
});

// ---------- 材料站 ----------

/**
 * 假材料站：boxes 是卸盒機裡排隊的界伏盒（每盒幾個音階盒），第一盒在 (3, 45, 7)。
 * 一盒被拿空就消失，nextBoxDelayMs 後彈出下一盒；沒有下一盒那格就是空氣。
 */
function stationBot({ y = 46, boxes = [100], nextBoxDelayMs = 5, autoPop = true, button = false, startEmpty = false } = {}) {
    const bot = worldBot({}, []);
    bot.entity.position = new Vec3(0, y, 0);
    bot.findBlocks = () => [new Vec3(3, 40, 7)];
    bot.boxes = [...boxes];
    bot.opened = 0;
    const setBox = () => {
        if (bot.boxes.length > 0) bot.world['3,45,7'] = { name: 'blue_shulker_box', boundingBox: 'block' };
        else delete bot.world['3,45,7'];
    };
    if (!startEmpty) setBox();
    bot.pressed = 0;
    if (button) {
        // 補貨按鈕：盒子 (3, 45, 7) 同一個 z、高一格、x +2
        bot.world['5,46,7'] = { name: 'birch_button', boundingBox: 'empty' };
        bot.activateBlock = async (block) => {
            assert.strictEqual(key(block.position), '5,46,7');
            bot.pressed += 1;
            setTimeout(setBox, nextBoxDelayMs);
        };
    }
    bot.window = () => ({
        containerItems: () => (bot.boxes[0] > 0 ? [{ name: 'note_block', count: bot.boxes[0] }] : []),
        withdraw: async (id, meta, count) => {
            bot.items.push({ name: 'note_block', count });
            bot.boxes[0] -= count;
            if (bot.boxes[0] === 0) {
                bot.boxes.shift();
                delete bot.world['3,45,7'];
                if (autoPop) setTimeout(setBox, nextBoxDelayMs);
            }
        }
    });
    return bot;
}

function withStation(fn) {
    return async () => {
        const restores = [
            override(config, { TELEPORT_WAIT_MS: 1 }),
            override(materials.STATION_CONFIG, { nextBoxWaitMs: 30, approach: false }),
            override(signChest, {
                runChestTransaction: async (bot, box, { work, isDone }) => {
                    assert.ok(box.name.endsWith('shulker_box'));
                    bot.opened += 1;
                    const abort = await work(bot.window(), 1);
                    if (abort) return { ok: false, reason: abort };
                    return { ok: isDone() };
                }
            })
        ];
        try {
            await fn();
        } finally {
            restores.reverse().forEach((r) => r());
        }
    };
}

test('材料站：傳送後找樣品、開界伏盒拿需要的數量；盒子還有貨就直接走', withStation(async () => {
    const bot = stationBot({ boxes: [100] });
    const result = await materials.fetchMaterial(bot, 'note_block', 70, () => true);
    assert.deepStrictEqual(result, { ok: true, got: 70, restock: null });
    assert.deepStrictEqual(bot.chats, [config.BUILD.MATERIAL_STATION.warp]);
    assert.strictEqual(bot.opened, 1);
}));

test('材料站：一盒拿空就等卸盒機彈出下一盒，不夠繼續拿', withStation(async () => {
    const bot = stationBot({ boxes: [100, 100] });
    const result = await materials.fetchMaterial(bot, 'note_block', 150, () => true);
    assert.deepStrictEqual(result, { ok: true, got: 150, restock: null });
    assert.strictEqual(bot.opened, 2);
    assert.deepStrictEqual(bot.boxes, [50]);
}));

test('材料站：剛好拿空也要等新盒子彈出才走，但不用再打開檢查；一彈出就走，不用等滿 5 秒', withStation(async () => {
    const restore = override(materials.STATION_CONFIG, { nextBoxWaitMs: 2000 });
    try {
        const bot = stationBot({ boxes: [70, 64], nextBoxDelayMs: 20 });
        const started = Date.now();
        const result = await materials.fetchMaterial(bot, 'note_block', 70, () => true);
        assert.deepStrictEqual(result, { ok: true, got: 70, restock: null });
        assert.strictEqual(bot.opened, 1);
        assert.ok(bot.world['3,45,7'], '新盒子已經彈出');
        assert.ok(Date.now() - started < 1000, '新盒子一出現就走');
    } finally {
        restore();
    }
}));

test('材料站：拿空後沒彈出新盒子 → 請主人補貨，但已經拿到的照樣算成功', withStation(async () => {
    const bot = stationBot({ boxes: [100] });
    const result = await materials.fetchMaterial(bot, 'note_block', 150, () => true);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.got, 100);
    assert.match(result.restock, /沒有彈出新的界伏盒.*請補貨/);
}));

test('材料站：小黑窗記下 BOT 位置（站在盒子正上方要標出來）、盒子那格的變化、有沒有吸到空盒', withStation(async () => {
    const bot = stationBot({ boxes: [100] });
    Object.assign(bot, EventEmitter.prototype);
    EventEmitter.call(bot);
    bot.entity.position = new Vec3(3.5, 46, 7.5); // 站在盒子 (3, 45, 7) 正上方
    const originalWindow = bot.window;
    bot.window = () => {
        const win = originalWindow();
        const withdraw = win.withdraw;
        win.withdraw = async (...args) => {
            await withdraw(...args);
            // 卸盒機把空盒推掉，BOT 把掉落的空盒吸走
            bot.items.push({ name: 'blue_shulker_box', count: 1 });
            bot.emit('playerCollect', bot.entity, { getDroppedItem: () => ({ name: 'blue_shulker_box', count: 1 }) });
        };
        return win;
    };
    const lines = [];
    const restoreLog = override(console, { log: (...args) => lines.push(args.join(' ')) });
    try {
        await materials.fetchMaterial(bot, 'note_block', 150, () => true);
    } finally {
        restoreLog();
    }
    const log = lines.join('\n');
    assert.match(log, /盒子在 \(3, 45, 7\)/);
    assert.match(log, /BOT 在 \(3\.5, 46\.0, 7\.5\)，⚠️ 正好站在盒子正上方/);
    assert.match(log, /盒子那格 \(3, 45, 7\) 是 air/);
    assert.match(log, /吸到 blue_shulker_box × 1.*可能吸走了卸盒機推掉的空盒/);
    assert.match(log, /包包裡界伏盒 多了 1 個/);
    assert.strictEqual(bot.listenerCount('playerCollect'), 0); // 拿完就不再監聽
}));

test('材料站：拿空後卸盒機沒彈出新盒 → 按補貨按鈕再等，彈出來就繼續拿', withStation(async () => {
    const bot = stationBot({ boxes: [100, 100], autoPop: false, button: true });
    bot.entity.position = new Vec3(4.5, 46, 6.5); // 站在盒子和按鈕中間，搆得到
    const result = await materials.fetchMaterial(bot, 'note_block', 150, () => true);
    assert.deepStrictEqual(result, { ok: true, got: 150, restock: null });
    assert.strictEqual(bot.pressed, 1);
    assert.strictEqual(bot.opened, 2);
}));

test('材料站：按了補貨按鈕還是沒彈出才算缺貨；找不到按鈕也照樣請補貨', withStation(async () => {
    const bot = stationBot({ boxes: [100], autoPop: false, button: true });
    bot.entity.position = new Vec3(4.5, 46, 6.5);
    const result = await materials.fetchMaterial(bot, 'note_block', 150, () => true);
    assert.strictEqual(result.got, 100);
    assert.strictEqual(bot.pressed, 1);
    assert.match(result.restock, /按了補貨按鈕也沒有.*請補貨/);

    const noButton = stationBot({ boxes: [100], autoPop: false });
    const other = await materials.fetchMaterial(noButton, 'note_block', 150, () => true);
    assert.match(other.restock, /找不到補貨按鈕.*請補貨/);
}));

test('材料站：到的時候盒子位置是空的 → 先按補貨按鈕叫一盒出來再拿', withStation(async () => {
    const bot = stationBot({ boxes: [100], button: true, startEmpty: true });
    bot.entity.position = new Vec3(4.5, 46, 6.5);
    const result = await materials.fetchMaterial(bot, 'note_block', 50, () => true);
    assert.deepStrictEqual(result, { ok: true, got: 50, restock: null });
    assert.strictEqual(bot.pressed, 1);

    const nothing = stationBot({ boxes: [], button: true, startEmpty: true });
    nothing.entity.position = new Vec3(4.5, 46, 6.5);
    const failed = await materials.fetchMaterial(nothing, 'note_block', 50, () => true);
    assert.strictEqual(failed.ok, false);
    assert.match(failed.reason, /沒有界伏盒.*按了補貨按鈕也沒彈出.*請補貨/);
}));

test('材料站：開盒前先到搆得到的地方；走不到也飛不到就不開，不當成缺貨', withStation(async () => {
    const restore = override(materials.nav, { approachBox: async () => ({ ok: false, reason: '走不到盒子旁邊：前面卡住' }) });
    try {
        const bot = stationBot({ boxes: [100] });
        const result = await materials.fetchMaterial(bot, 'note_block', 50, () => true);
        assert.strictEqual(result.ok, false);
        assert.strictEqual(bot.opened, 0);          // 沒去開
        assert.match(result.reason, /走不到盒子旁邊/);
        assert.strictEqual(result.restock, null);   // 不請主人補貨
    } finally {
        restore();
    }
}));

test('材料站靠近盒子：搆得到不動；先走，走不到才飛（飛完回報要落地）', async () => {
    const hover = require('./hover');
    const movement = require('../task/movement');
    const boxPos = new Vec3(3, 45, 7);
    const calls = [];
    let reachable = false;
    const restores = [
        override(hover, {
            canReachFrom: () => reachable,
            getWithinReach: async () => { calls.push('fly'); reachable = true; return { ok: true, flying: true }; }
        }),
        override(movement, { planAndWalk: async () => { calls.push('walk'); return { ok: false, reason: '卡住' }; } })
    ];
    try {
        const bot = worldBot();
        reachable = true;
        assert.deepStrictEqual(await materials.nav.approachBox(bot, boxPos, () => true), { ok: true });
        assert.deepStrictEqual(calls, []);

        reachable = false;
        assert.deepStrictEqual(await materials.nav.approachBox(bot, boxPos, () => true), { ok: true, flying: true });
        assert.deepStrictEqual(calls, ['walk', 'fly']);
    } finally {
        restores.forEach((r) => r());
    }
});

/** 材料站地板：glass 是玻璃走道（Y=45），其他格是綠寶石；盒子在 Y=45。 */
function glassStation({ glass, start }) {
    const world = {};
    for (let x = -6; x <= 6; x++) for (let z = -6; z <= 12; z++) world[`${x},45,${z}`] = { name: 'emerald_block', boundingBox: 'block' };
    for (const [x, z] of glass) world[`${x},45,${z}`] = { name: 'glass', boundingBox: 'block' };
    const bot = worldBot(world);
    bot.registry = require('prismarine-registry')('1.20.4');
    bot.entity.position = start.clone();
    bot.clearControlStates = () => { };
    bot.goals = [];
    bot.pathfinder = {
        movements: 'default',
        setMovements(m) { this.movements = m; },
        stop() { },
        setGoal() { },
        goto: async (goal) => {
            bot.goals.push(goal);
            bot.usedMovements = bot.pathfinder.movements;
            bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
        }
    };
    return bot;
}

test('材料站站位：已經踩在玻璃上又搆得到盒子就不動', async () => {
    const bot = glassStation({ glass: [[0, 0], [0, 1], [0, 2]], start: new Vec3(0.5, 46, 1.5) });
    const result = await materials.nav.standOnGlassNear(bot, new Vec3(2, 45, 1), () => true);
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(bot.goals.length, 0);
});

test('材料站站位：搆不到就沿著玻璃走到離盒子最近的那塊玻璃，只准踩玻璃，走完把走法設定還回去', async () => {
    // 玻璃走道 x=0、z=0..10；盒子在 (2, 45, 9)；BOT 在走道另一頭 z=0
    const glass = Array.from({ length: 11 }, (_, z) => [0, z]);
    const bot = glassStation({ glass, start: new Vec3(0.5, 46, 0.5) });
    const box = new Vec3(2, 45, 9);
    assert.deepStrictEqual(materials.findStandSpot(bot, box).feet, new Vec3(0.5, 46, 9.5));
    const result = await materials.nav.standOnGlassNear(bot, box, () => true);
    assert.deepStrictEqual(result, { ok: true });
    assert.deepStrictEqual([bot.goals[0].x, bot.goals[0].y, bot.goals[0].z], [0, 46, 9]);
    // 用的走法：腳下是玻璃的格子成本 0、不是玻璃的 100（不會走下去）；頭那格（上一層）不擋
    const step = bot.usedMovements.exclusionStep.bind(bot.usedMovements);
    assert.strictEqual(step({ position: new Vec3(0, 46, 5) }), 0);
    assert.strictEqual(step({ position: new Vec3(1, 46, 5) }), 100);
    assert.strictEqual(step({ position: new Vec3(0, 47, 5) }), 0);
    assert.strictEqual(step({ position: new Vec3(0, 45, 5) }), 100);
    assert.strictEqual(bot.pathfinder.movements, 'default');
});

test('材料站站位：用真的 pathfinder 算，只踩玻璃的路算得出來，而且不抄綠寶石的捷徑', () => {
    const AStar = require('mineflayer-pathfinder/lib/astar');
    const Move = require('mineflayer-pathfinder/lib/move');
    const { goals } = require('mineflayer-pathfinder');
    const registry = require('prismarine-registry')('1.20.4');
    const Block = require('prismarine-block')(registry);
    // L 形玻璃：x=0 從 z=0 走到 z=6，再沿 z=6 走到 x=6；其他地板是綠寶石（也能走，但不准踩）
    const glass = new Set();
    for (let z = 0; z <= 6; z++) glass.add(`0,${z}`);
    for (let x = 0; x <= 6; x++) glass.add(`${x},6`);
    const bot = {
        registry,
        entities: {},
        game: { minY: -64, height: 384 },
        entity: { position: new Vec3(0.5, 46, 0.5) },
        blockAt(pos) {
            const p = pos.floored();
            let name = 'air';
            if (p.y === 45 && Math.abs(p.x) <= 8 && p.z >= -2 && p.z <= 8) name = glass.has(`${p.x},${p.z}`) ? 'glass' : 'emerald_block';
            const block = Block.fromStateId(registry.blocksByName[name].defaultState, 0);
            block.position = p;
            return block;
        }
    };
    const movements = materials.glassMovements(bot);
    const start = new Move(0, 46, 0, 0, 0);
    const result = new AStar(start, movements, new goals.GoalBlock(6, 46, 6), 2000).compute();
    assert.strictEqual(result.status, 'success');
    for (const node of result.path) {
        assert.strictEqual(node.y, 46, `${node.x},${node.y},${node.z} 不在站的那層`);
        assert.ok(glass.has(`${node.x},${node.z}`), `${node.x},${node.z} 腳下不是玻璃`);
    }
});

test('材料站站位：附近沒有玻璃就照舊辦法走／飛過去', async () => {
    const hover = require('./hover');
    const movement = require('../task/movement');
    const bot = glassStation({ glass: [], start: new Vec3(0.5, 46, 0.5) });
    const calls = [];
    const restores = [
        override(materials.STATION_CONFIG, { approach: true }),
        override(hover, { canReachFrom: () => calls.includes('walk') }),
        override(movement, { planAndWalk: async () => { calls.push('walk'); return { ok: true }; } })
    ];
    try {
        const result = await materials.nav.approachBox(bot, new Vec3(2, 45, 9), () => true);
        assert.deepStrictEqual(result, { ok: true });
        assert.deepStrictEqual(calls, ['walk']);
    } finally {
        restores.forEach((r) => r());
    }
});

test('材料站：開不了盒（逾時）不是缺貨，不請主人補貨', withStation(async () => {
    const restore = override(signChest, { runChestTransaction: async () => ({ ok: false, reason: '無法開啟箱子' }) });
    try {
        const bot = stationBot({ boxes: [100] });
        const result = await materials.fetchMaterial(bot, 'note_block', 50, () => true);
        assert.strictEqual(result.ok, false);
        assert.match(result.reason, /拿材料失敗：無法開啟箱子/);
        assert.strictEqual(result.restock, null);
    } finally {
        restore();
    }
}));

test('材料站：一開始盒子就是空的 → 沒拿到，請主人補貨', withStation(async () => {
    const bot = stationBot({ boxes: [0] });
    const result = await materials.fetchMaterial(bot, 'note_block', 10, () => true);
    assert.strictEqual(result.ok, false);
    assert.match(result.reason, /是空的.*請補貨/);
}));

test('材料站：傳送後高度不對就不找；背包空間算法', async () => {
    const restoreConfig = override(config, { TELEPORT_WAIT_MS: 1 });
    try {
        const bot = stationBot({ y: 80 });
        const result = await materials.fetchMaterial(bot, 'note_block', 10, () => true);
        assert.strictEqual(result.ok, false);
        assert.match(result.reason, /不是材料站/);

        const packed = worldBot({}, [{ name: 'note_block', count: 60 }, { name: 'dirt', count: 64 }]);
        assert.strictEqual(materials.freeSpaceFor(packed, 'note_block'), 34 * 64 + 4);
    } finally {
        restoreConfig();
    }
});

// ---------- 工地 ----------

function fakeBlueprint(cells = []) {
    const blocks = new Map(cells.map((c) => [key(c.pos), c]));
    return {
        file: 'test.litematic', dimension: 'the_end', placement: { origin: [0, 0, 0] },
        min: new Vec3(0, 0, 0), max: new Vec3(10, 5, 10), blocks,
        counts: { note_block: cells.filter((c) => c.name === 'note_block').length },
        at: (x, y, z) => blocks.get(`${x},${y},${z}`) || null
    };
}

test('到工地：不在就照設定的指令傳送；沒設定指令就請主人帶過去', async () => {
    const restoreConfig = override(config, { TELEPORT_WAIT_MS: 1 });
    const restoreSite = override(config.BUILD, { SITE_COMMANDS: [{ cmd: '/ts 97' }, { cmd: '/homes HIRO_NAGA' }] });
    try {
        const bp = fakeBlueprint();
        const bot = worldBot();
        bot.game = { dimension: 'overworld' };
        bot.entity.position = new Vec3(5000, 64, 5000);
        bot.chat = (text) => {
            bot.chats.push(text);
            if (text.startsWith('/homes')) { bot.game.dimension = 'the_end'; bot.entity.position = new Vec3(5, 1, 5); }
        };
        assert.deepStrictEqual(await site.travelToSite(bot, bp, () => true), { ok: true, traveled: true });
        assert.deepStrictEqual(bot.chats, ['/ts 97', '/homes HIRO_NAGA']);
        assert.deepStrictEqual(await site.travelToSite(bot, bp, () => true), { ok: true, traveled: false });

        config.BUILD.SITE_COMMANDS = [];
        bot.game.dimension = 'overworld';
        assert.match((await site.travelToSite(bot, bp, () => true)).reason, /tpahere/);
    } finally {
        restoreSite();
        restoreConfig();
    }
});

test('到工地：安全模式確認不了就不蓋；現場跟藍圖對不上就不蓋', async () => {
    const restoreSiteConfig = override(site.SITE_CONFIG, { chunkWaitMs: 0, minAlignmentSample: 2 });
    let safeOk = false;
    const restoreSafe = override(safeMode, { ensureSafeMode: async () => (safeOk ? { ok: true } : { ok: false, reason: '沒回覆' }) });
    try {
        const cells = [0, 1, 2, 3].map((x) => ({ pos: new Vec3(x, 1, 0), name: 'stone', props: {} }));
        const bp = fakeBlueprint(cells);
        const bot = worldBot({ '0,1,0': { name: 'stone' }, '1,1,0': { name: 'stone' }, '2,1,0': { name: 'dirt' }, '3,1,0': { name: 'dirt' } });
        bot.game = { dimension: 'the_end' };
        bot.entity.position = new Vec3(1, 1, 1);

        assert.match((await site.arriveAtSite(bot, bp, () => true)).reason, /安全模式/);
        safeOk = true;
        assert.deepStrictEqual(await site.arriveAtSite(bot, bp, () => true), { ok: true }); // 吻合 50%，剛好過

        bot.world['1,1,0'] = { name: 'glass' };
        bot.world['4,1,0'] = { name: 'stone' };
        bp.blocks.set('4,1,0', { pos: new Vec3(4, 1, 0), name: 'stone', props: {} });
        const result = await site.arriveAtSite(bot, bp, () => true); // 吻合 2/5
        assert.strictEqual(result.ok, false);
        assert.match(result.reason, /位置可能對錯/);
    } finally {
        restoreSafe();
        restoreSiteConfig();
    }
});

// ---------- 要做的格子 ----------

test('列出要做的格子：要調音的、底下有方塊的、懸空的；只做懸空時不調音', () => {
    const note = (x, n) => ({ pos: new Vec3(x, 1, 0), name: 'note_block', props: { instrument: 'banjo', note: String(n), powered: 'false' } });
    const cells = [note(0, 1), note(1, 2), note(2, 3), note(3, 4)];
    const bp = fakeBlueprint([...cells, ...cells.map((c) => ({ pos: c.pos.offset(0, -1, 0), name: 'hay_block', props: { axis: 'y' } }))]);
    const bot = worldBot({
        '0,1,0': noteState(1), '0,0,0': { name: 'hay_block' },  // 正確
        '1,1,0': noteState(9), '1,0,0': { name: 'hay_block' },  // 要調音
        '2,0,0': { name: 'hay_block' }                          // 可以放；3 是懸空
    });
    const all = jobs.planJob(bot, bp, { block: 'note_block' });
    assert.deepStrictEqual(all.pool.map((t) => `${t.pos.x}:${t.action}`), ['1:tune', '2:place', '3:place']);
    assert.strictEqual(all.placeLeft, 2);
    assert.strictEqual(all.done, 1);
    const floating = jobs.planJob(bot, bp, { block: 'note_block', onlyFloating: true });
    assert.deepStrictEqual(floating.pool.map((t) => t.pos.x), [3]);
});

// ---------- 全部蓋 ----------

/**
 * 假工地：cells 是還沒做的格子（x 座標），bad 是怎麼做都失敗的格子。
 * 換掉 materials、site、jobs，只測全部蓋的流程：拿材料、一輪一輪、失敗跳過、回報。
 */
function fakeBuildSite({ cells, bad = [], perTrip = 3, buildOk = true, failReason = '放不下去' }) {
    const remaining = new Set(cells);
    const s = { inventory: 0, fetches: 0, arrivals: 0, attempts: {} };
    const restores = [
        override(materials, {
            countItem: () => s.inventory,
            fetchMaterial: async () => { s.fetches += 1; s.inventory += perTrip; return { ok: true, got: perTrip }; }
        }),
        override(site, {
            arriveAtSite: async () => { s.arrivals += 1; return { ok: true }; },
            isAtSite: () => true
        }),
        override(jobs, {
            planJob: () => ({
                summary: `剩 ${remaining.size}`,
                pool: [...remaining].map((x) => ({ pos: new Vec3(x, 1, 0), action: 'place' })),
                placeLeft: remaining.size,
                done: cells.length - remaining.size,
                total: cells.length,
                label: (t) => `(${t.pos.x})`,
                buildOne: async (bot, t) => {
                    s.attempts[t.pos.x] = (s.attempts[t.pos.x] || 0) + 1;
                    if (!buildOk || bad.includes(t.pos.x)) return { ok: false, reason: failReason };
                    s.inventory -= 1;
                    remaining.delete(t.pos.x);
                    return { ok: true, text: ' 隔空放' };
                }
            })
        })
    ];
    buildMode.useBlueprint(fakeBlueprint([{ pos: new Vec3(0, 1, 0), name: 'note_block', props: {} }]));
    return { s, remaining, restore: () => { restores.forEach((r) => r()); buildMode.useBlueprint(null); } };
}

async function runBuildToEnd(bot) {
    const replies = [];
    buildMode.startBuild(bot, { block: 'note_block' }, (text) => replies.push(text));
    const deadline = Date.now() + 3000;
    while (buildMode.isBuildRunning() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!buildMode.isBuildRunning(), '全部蓋應該自己結束');
    return replies;
}

function buildBot() {
    const bot = Object.assign(new EventEmitter(), worldBot());
    bot.entity.position = new Vec3(0, 2, 0);
    bot.physics = { gravity: 0.08 };
    bot.health = 20;
    return bot;
}

test('全部蓋：材料用完就回去拿，一輪一輪做到完成；一直失敗的格子跳過並列出', async () => {
    const { s, remaining, restore } = fakeBuildSite({ cells: [1, 2, 3, 4, 5, 6, 7], bad: [4], perTrip: 3 });
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.deepStrictEqual([...remaining], [4]);
        assert.strictEqual(s.attempts[4], 2);       // 試 2 次就跳過
        // 6 個好的格子一趟 3 個 → 2 趟；失敗過一次的 4 號還有第二次機會，再拿一趟材料重試，第二次也失敗才跳過
        assert.strictEqual(s.fetches, 3);
        assert.ok(replies.some((t) => t.startsWith('📊 第 1 輪結束')));
        assert.ok(replies.some((t) => t.includes('能做的都做完了')));
        assert.ok(replies.some((t) => t.includes('跳過 1 格') && t.includes('(4)')));
        assert.match(buildMode.getProgress(), /能做的都做完了/);
    } finally {
        restore();
    }
});

test('全部蓋：飛行時間用完（連續 20 格因為不能飛而失敗）就結束建築', async () => {
    const cells = Array.from({ length: 40 }, (_, i) => i + 1);
    const { s, remaining, restore } = fakeBuildSite({
        cells, bad: cells, perTrip: 64, failReason: '飛不過去（伺服器現在不准飛），走也走不到（沒有可以走的路）'
    });
    try {
        const replies = await runBuildToEnd(buildBot());
        const tries = Object.values(s.attempts).reduce((a, b) => a + b, 0);
        assert.strictEqual(tries, buildMode.BUILD_CONFIG.maxFlightFailures); // 第 20 格失敗就停，不再試下一格
        assert.strictEqual(remaining.size, 40);
        assert.ok(replies.some((t) => t.includes('飛行時間用完了') && t.includes('讀不到側邊欄') && t.includes('回去做任務')));
        assert.match(buildMode.getProgress(), /飛行時間用完了/);
    } finally {
        restore();
    }
});

test('全部蓋：一般的失敗（不是飛不過去）不算飛行時間用完', async () => {
    const cells = Array.from({ length: 25 }, (_, i) => i + 1);
    const { s, restore } = fakeBuildSite({ cells, bad: cells, perTrip: 64 });
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.ok(!replies.some((t) => t.includes('飛行時間用完了')));
        assert.strictEqual(s.attempts[1], 2); // 照舊每格試 2 次才跳過
    } finally {
        restore();
    }
});

test('isFlightFailure：不准飛、被拉回、收回權限算；能飛時撞到方塊不算', () => {
    const bot = {}; // 沒裝飛行監聽 = 不能飛
    assert.ok(buildMode.isFlightFailure(bot, '飛不過去（伺服器現在不准飛），走也走不到'));
    assert.ok(buildMode.isFlightFailure(bot, '飛往 (1, 2, 3) 失敗（伺服器把 BOT 拉回原位）'));
    assert.ok(buildMode.isFlightFailure(bot, '飛到一半伺服器收回飛行權限'));
    assert.ok(buildMode.isFlightFailure(bot, '飛不過去（會撞到 stone_slab），走也走不到')); // 現在不能飛
    assert.ok(!buildMode.isFlightFailure(bot, '放不下去：must be holding an item to place'));
    assert.ok(!buildMode.isFlightFailure(bot, undefined));
});

test('flightTimeOut：側邊欄 0 天 0 秒第一格就停；還有時間不停；讀不到才看連續失敗格數', () => {
    const read = (time) => () => time;
    const max = buildMode.BUILD_CONFIG.maxFlightFailures;
    assert.match(buildMode.flightTimeOut({}, 1, read({ days: 0, seconds: 0, max: 2520 })), /側邊欄：領地飛行 0 天 0\/2,520 秒/);
    assert.strictEqual(buildMode.flightTimeOut({}, max + 5, read({ days: 0, seconds: 30, max: 2520 })), null);
    assert.strictEqual(buildMode.flightTimeOut({}, max + 5, read({ days: 2, seconds: 0, max: 2520 })), null);
    assert.strictEqual(buildMode.flightTimeOut({}, max - 1, read(null)), null);
    assert.match(buildMode.flightTimeOut({}, max, read(null)), /讀不到側邊欄/);
});

test('全部蓋：沒有要做的就直接結束，不去拿材料', async () => {
    const { s, restore } = fakeBuildSite({ cells: [] });
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.strictEqual(s.arrivals, 1);
        assert.ok(replies.some((t) => t.includes('能做的都做完了')));
    } finally {
        restore();
    }
});

test('全部蓋：剛開始先到工地看還缺幾個，只拿缺的（不照藍圖總數拿）', async () => {
    const { s, remaining, restore } = fakeBuildSite({ cells: [1, 2] });
    const asked = [];
    const restoreFetch = override(materials, {
        fetchMaterial: async (bot, item, count) => { asked.push(count); s.inventory += count; return { ok: true, got: count }; }
    });
    const origLog = console.log;
    const logs = [];
    console.log = (text) => logs.push(text);
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.deepStrictEqual(asked, [2]);          // 現場只缺 2 個，就拿 2 個
        assert.deepStrictEqual([...remaining], []);
        assert.ok(logs.some((t) => t.includes('先看過工地：還要放 音階盒 2')));
        assert.ok(replies.some((t) => t.startsWith('📊 第 1 輪結束')));  // 先看工地那趟不算一輪
        assert.ok(!replies.some((t) => t.startsWith('📊 第 2 輪結束')));
    } finally {
        console.log = origLog;
        restoreFetch();
        restore();
    }
});

test('全部蓋：拿不到材料就停下回報', async () => {
    const { restore } = fakeBuildSite({ cells: [1, 2] });
    const restoreFetch = override(materials, { fetchMaterial: async () => ({ ok: false, got: 0, reason: '材料站的 note_block 界伏盒空了' }) });
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.ok(replies.some((t) => t.includes('拿不到材料') && t.includes('空了')));
    } finally {
        restoreFetch();
        restore();
    }
});

test('全部蓋：材料站沒貨了先私訊補貨，身上的蓋完才停', async () => {
    const { s: site_, remaining, restore } = fakeBuildSite({ cells: [1, 2, 3, 4, 5] });
    let trips = 0;
    const restoreFetch = override(materials, {
        fetchMaterial: async () => {
            trips += 1;
            if (trips === 1) {
                site_.inventory += 3;
                return { ok: true, got: 3, restock: '材料站的 note_block 等了 5 秒沒有彈出新的界伏盒，請補貨' };
            }
            return { ok: false, got: 0, reason: '材料站的 note_block 界伏盒是空的，請補貨', restock: '材料站的 note_block 界伏盒是空的，請補貨' };
        }
    });
    try {
        const replies = await runBuildToEnd(buildBot());
        assert.deepStrictEqual([...remaining], [4, 5]); // 拿到的 3 個都蓋了
        assert.ok(replies.some((t) => t.startsWith('📦') && t.includes('請補貨') && t.includes('先拿去蓋')));
        assert.ok(replies.some((t) => t.includes('拿不到材料')));
    } finally {
        restoreFetch();
        restore();
    }
});

/**
 * 假工地（好幾種材料）：cells 是 [x, y, 方塊]；stock 是材料站每種材料還有幾個（沒寫 = 沒貨），每趟最多拿 count。
 */
function fakeMultiSite({ cells, stock, counts }) {
    const remaining = new Map(cells.map(([x, y, block]) => [`${x},${y}`, { x, y, block }]));
    const s = { inv: {}, trips: [], order: [] };
    const restores = [
        override(materials, {
            countItem: (bot, name) => s.inv[name] || 0,
            fetchMaterial: async (bot, name, count, active, { warp } = {}) => {
                if (warp !== false) s.trips.push([]);
                s.trips[s.trips.length - 1].push(name);
                const got = Math.min(count, stock[name] || 0);
                stock[name] = (stock[name] || 0) - got;
                s.inv[name] = (s.inv[name] || 0) + got;
                const empty = `材料站的 ${name} 界伏盒是空的，請補貨`;
                return got > 0 ? { ok: true, got } : { ok: false, got: 0, reason: empty, restock: empty };
            }
        }),
        override(site, { arriveAtSite: async () => ({ ok: true }), isAtSite: () => true }),
        override(jobs, {
            planJob: (bot, bp, { block }) => {
                const mine = [...remaining.values()].filter((c) => c.block === block);
                return {
                    summary: `${block} 剩 ${mine.length}`,
                    pool: mine.map((c) => ({ pos: new Vec3(c.x, c.y, 0), action: 'place' })),
                    placeLeft: mine.length,
                    done: 0,
                    total: mine.length,
                    label: (t) => `${block}(${t.pos.x},${t.pos.y})`,
                    buildOne: async (b, t) => {
                        s.inv[block] -= 1;
                        remaining.delete(`${t.pos.x},${t.pos.y}`);
                        s.order.push(`${block}(${t.pos.x},${t.pos.y})`);
                        return { ok: true, text: '' };
                    }
                };
            }
        })
    ];
    const bp = fakeBlueprint([]);
    bp.counts = counts;
    buildMode.useBlueprint(bp);
    return { s, remaining, restore: () => { restores.forEach((r) => r()); buildMode.useBlueprint(null); } };
}

async function runOptionsToEnd(bot, options) {
    const replies = [];
    buildMode.startBuild(bot, options, (text) => replies.push(text));
    const deadline = Date.now() + 3000;
    while (buildMode.isBuildRunning() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!buildMode.isBuildRunning(), '全部蓋應該自己結束');
    return replies;
}

test('全部蓋全部方塊：缺貨的材料先跳過、蓋其他的；補貨後接著蓋；只剩缺貨的就停下列出來', async () => {
    const stock = { stone: 100, note_block: 0 };
    const { s, remaining, restore } = fakeMultiSite({
        cells: [[1, 1, 'stone'], [2, 1, 'stone'], [3, 1, 'note_block'], [4, 1, 'note_block']],
        stock,
        counts: { stone: 2, note_block: 2, red_bed: 5 }
    });
    const restoreFetch = override(materials, {
        fetchMaterial: (() => {
            const inner = materials.fetchMaterial;
            return async (...args) => {
                // 第二趟去之前主人補了 1 個音階盒
                if (s.trips.length === 1 && args[4] && args[4].warp !== false) stock.note_block = 1;
                return inner(...args);
            };
        })()
    });
    try {
        const replies = await runOptionsToEnd(buildBot(), { all: true });
        assert.ok(replies.some((t) => t.includes('還不會放') && t.includes('red_bed 5')));
        // 第一趟：音階盒沒貨 → 私訊、跳過，先蓋石頭
        assert.deepStrictEqual(s.trips[0], ['note_block', 'stone']); // 一趟拿兩種，只傳送一次
        assert.ok(replies.some((t) => t.includes('音階盒缺貨') && t.includes('先跳過')));
        assert.deepStrictEqual(s.order.slice(0, 2), ['stone(1,1)', 'stone(2,1)']);
        // 第二趟：補了 1 個 → 蓋 1 個；第三趟又沒了 → 只剩缺貨的，停下列出來
        assert.ok(replies.some((t) => t.includes('音階盒補貨了')));
        assert.deepStrictEqual([...remaining.values()].map((c) => c.block), ['note_block']);
        assert.ok(replies.some((t) => t.includes('拿不到材料') && t.includes('停止')));
        assert.ok(replies.some((t) => t.includes('其他能蓋的都蓋好了') && t.includes('缺：音階盒')));
    } finally {
        restoreFetch();
        restore();
    }
});

test('全部蓋：同一直排先蓋下面再蓋上面，其他照遠近', async () => {
    const { s, restore } = fakeMultiSite({
        cells: [[0, 3, 'stone'], [0, 2, 'stone'], [0, 1, 'stone'], [5, 1, 'stone']],
        stock: { stone: 100 },
        counts: { stone: 4 }
    });
    try {
        const bot = buildBot();
        bot.entity.position = new Vec3(0.5, 4, 3); // 在那一排的上面
        await runOptionsToEnd(bot, { all: true });
        assert.deepStrictEqual(s.order, ['stone(0,1)', 'stone(0,2)', 'stone(0,3)', 'stone(5,1)']);
    } finally {
        restore();
    }
});

test('戴南瓜：頭上空著、背包有南瓜才戴', async () => {
    const equipped = [];
    const bot = {
        inventory: { slots: [], items: () => [{ name: 'dirt' }, { name: 'carved_pumpkin' }] },
        equip: async (item, where) => equipped.push(`${item.name}@${where}`)
    };
    await buildMode.wearPumpkin(bot);
    assert.deepStrictEqual(equipped, ['carved_pumpkin@head']);

    bot.inventory.slots[5] = { name: 'carved_pumpkin' };
    await buildMode.wearPumpkin(bot);
    assert.strictEqual(equipped.length, 1); // 已經戴著就不動

    const none = { inventory: { slots: [], items: () => [] }, equip: async () => assert.fail('沒有南瓜不該戴') };
    await buildMode.wearPumpkin(none);
});

test('全部蓋：bp stop 之後不再做下一格', async () => {
    const { s, restore } = fakeBuildSite({ cells: [1, 2, 3, 4, 5, 6], perTrip: 10 });
    const planJob = jobs.planJob;
    jobs.planJob = (...args) => {
        const job = planJob(...args);
        const buildOne = job.buildOne;
        job.buildOne = async (...a) => { const r = await buildOne(...a); buildMode.stopBuild(); return r; };
        return job;
    };
    try {
        await runBuildToEnd(buildBot());
        assert.strictEqual(Object.keys(s.attempts).length, 1);
    } finally {
        jobs.planJob = planJob;
        restore();
    }
});

test('全部蓋：被打死就中斷這一輪，重生後重新拿材料、傳送、接著蓋；做到一半那格不算失敗', async () => {
    const restoreConfig = override(buildMode.BUILD_CONFIG, { afterRespawnMs: 0 });
    const { s, remaining, restore } = fakeBuildSite({ cells: [1, 2, 3, 4], perTrip: 10 });
    const bot = buildBot();
    const planJob = jobs.planJob;
    let killed = false;
    jobs.planJob = (...args) => {
        const job = planJob(...args);
        const buildOne = job.buildOne;
        job.buildOne = async (b, t, active) => {
            if (t.pos.x === 3 && !killed) {
                killed = true;
                s.inventory = 0; // 死掉東西掉光
                bot.emit('death');
                return { ok: false, reason: '被打了' };
            }
            return buildOne(b, t, active);
        };
        return job;
    };
    try {
        const replies = await runBuildToEnd(bot);
        assert.deepStrictEqual([...remaining], []);
        assert.ok(replies.some((t) => t.includes('被打死了，重生後重新 build')));
        assert.ok(replies.some((t) => t.includes('被打死了') && t.startsWith('📊')));
        assert.strictEqual(s.fetches, 2);            // 重生後材料掉光，再拿一次
        assert.ok(!replies.some((t) => t.startsWith('⚠️ 跳過')));  // 被打死時做到一半的那格沒被記成失敗
        assert.strictEqual(bot.listenerCount('death'), 0); // 結束後不留監聽
    } finally {
        jobs.planJob = planJob;
        restore();
        restoreConfig();
    }
});

test('全部蓋：短時間被打死太多次就停下', async () => {
    const restoreConfig = override(buildMode.BUILD_CONFIG, { afterRespawnMs: 0, maxDeaths: 2 });
    const { restore } = fakeBuildSite({ cells: [1, 2, 3], perTrip: 10 });
    const bot = buildBot();
    const planJob = jobs.planJob;
    jobs.planJob = (...args) => ({ ...planJob(...args), buildOne: async () => { bot.emit('death'); return { ok: false, reason: '被打了' }; } });
    try {
        const replies = await runBuildToEnd(bot);
        assert.ok(replies.some((t) => t.includes('被打死 2 次') && t.includes('太危險')));
    } finally {
        jobs.planJob = planJob;
        restore();
        restoreConfig();
    }
});

test('全部蓋：程式出錯就等一下自動重新 build', async () => {
    const restoreConfig = override(buildMode.BUILD_CONFIG, { crashRestartMs: 10 });
    const { remaining, restore } = fakeBuildSite({ cells: [1, 2], perTrip: 10 });
    const planJob = jobs.planJob;
    let thrown = false;
    jobs.planJob = (...args) => {
        if (!thrown) {
            thrown = true;
            throw new Error('讀不到區塊');
        }
        return planJob(...args);
    };
    try {
        const replies = [];
        buildMode.startBuild(buildBot(), { block: 'note_block' }, (text) => replies.push(text));
        const deadline = Date.now() + 3000;
        while (!replies.some((t) => t.includes('能做的都做完了')) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
        assert.ok(replies.some((t) => t.includes('出錯') && t.includes('秒後重新 build') && t.includes('讀不到區塊')));
        assert.deepStrictEqual([...remaining], []);
    } finally {
        buildMode.stopBuild();
        jobs.planJob = planJob;
        restore();
        restoreConfig();
    }
});

// ---------- bp 指令 ----------

test('bp status：沒在跑、在跑時的回覆', async () => {
    const replies = [];
    const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => { } };
    await handleBuildCommand({}, 'status', hooks);
    assert.match(replies.pop(), /沒在跑/);
});

test('bp check：不在工地就停下其他工作、傳送過去再比對；到不了就回報；建築模式在跑就不插手', async () => {
    const bp = fakeBlueprint();
    const restore = override(buildMode, { getBlueprint: () => bp });
    const restoreConfig = override(config, { TELEPORT_WAIT_MS: 1 });
    const restoreSite = override(config.BUILD, { SITE_COMMANDS: [{ cmd: '/ts 97' }, { cmd: '/homes HIRO_NAGA' }] });
    const restoreWait = override(site.SITE_CONFIG, { chunkWaitMs: 1 });
    const origLog = console.log;
    console.log = () => { };
    try {
        const bot = worldBot();
        bot.game = { dimension: 'overworld' };
        bot.entity.position = new Vec3(500, 64, 0);
        bot.chat = (text) => {
            bot.chats.push(text);
            if (text.startsWith('/homes')) { bot.game.dimension = 'the_end'; bot.entity.position = new Vec3(5, 1, 5); }
        };
        const replies = [];
        let stopped = 0;
        await handleBuildCommand(bot, 'check', { reply: (t) => replies.push(t), stopOtherModes: () => { stopped += 1; } });
        assert.match(replies[0], /我在 overworld，離藍圖 489 格.*先過去再比對/);
        assert.strictEqual(stopped, 1);
        assert.deepStrictEqual(bot.chats, ['/ts 97', '/homes HIRO_NAGA']);
        assert.match(replies[1], /^🔍 全部方塊吻合/);

        // 傳送完還是不在工地
        bot.game.dimension = 'overworld';
        bot.entity.position = new Vec3(500, 64, 0);
        bot.chat = (text) => bot.chats.push(text);
        replies.length = 0;
        await handleBuildCommand(bot, 'check', { reply: (t) => replies.push(t), stopOtherModes: () => { } });
        assert.match(replies.pop(), /❌ 到不了工地：傳送完在 overworld/);

        // 建築模式在跑（例如在材料站）：不傳送
        const restoreRunning = override(buildMode, { isBuildRunning: () => true });
        try {
            bot.chats.length = 0;
            replies.length = 0;
            await handleBuildCommand(bot, 'check', { reply: (t) => replies.push(t), stopOtherModes: () => { throw new Error('不該停其他模式'); } });
            assert.match(replies.pop(), /建築模式進行中，等它回工地/);
            assert.deepStrictEqual(bot.chats, []);
        } finally {
            restoreRunning();
        }
    } finally {
        console.log = origLog;
        restoreWait();
        restoreSite();
        restoreConfig();
        restore();
    }
});

test('到工地：側邊欄看得到已經在那個分流就不送 /ts，直接 /homes', async () => {
    const shard = require('../core/shard');
    const restoreConfig = override(config, { TELEPORT_WAIT_MS: 1 });
    const restoreSite = override(config.BUILD, { SITE_COMMANDS: [{ cmd: '/ts 97', wait: 10 }, { cmd: '/homes HIRO_NAGA' }] });
    const restoreShard = override(shard, { currentShard: () => 97 });
    const origLog = console.log;
    console.log = () => { };
    try {
        const bp = fakeBlueprint();
        const bot = worldBot();
        bot.game = { dimension: 'the_end' };
        bot.entity.position = new Vec3(5000, 64, 5000);
        bot.chat = (text) => {
            bot.chats.push(text);
            if (text.startsWith('/homes')) bot.entity.position = new Vec3(5, 1, 5);
        };
        const started = Date.now();
        assert.deepStrictEqual(await site.travelToSite(bot, bp, () => true), { ok: true, traveled: true });
        assert.deepStrictEqual(bot.chats, ['/homes HIRO_NAGA']);
        assert.ok(Date.now() - started < 3000); // 沒有等 /ts 的 10 秒
    } finally {
        console.log = origLog;
        restoreShard();
        restoreSite();
        restoreConfig();
    }
});

test('bp load 失敗：把原因回給主人，不丟錯', async () => {
    const restore = override(buildMode, { reloadBlueprint: async () => { throw new Error('沒有開著的投影'); } });
    try {
        const replies = [];
        await handleBuildCommand({}, 'load', { reply: (t) => replies.push(t), stopOtherModes: () => { } });
        assert.deepStrictEqual(replies, ['❌ 沒有開著的投影']);
    } finally {
        restore();
    }
});

test('全部蓋：挑不到投影（好幾個開著）是設定問題 → 回覆怎麼修就停下，不自動重來', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-cfg-'));
    const placement = (file) => ({ schematic: file, origin: [0, 0, 0], enabled: true, placements: [] });
    fs.writeFileSync(path.join(dir, 'litematica_test.server_dim_minecraft_overworld.json'), JSON.stringify({ placements: { placements: [placement('C:\\a\\farm.litematic')] } }));
    fs.writeFileSync(path.join(dir, 'litematica_test.server_dim_minecraft_the_end.json'), JSON.stringify({ placements: { placements: [placement('C:\\a\\song.litematic')] } }));
    const restores = [
        override(config.BUILD, { LITEMATICA_CONFIG_DIR: dir, LITEMATICA_WORLD: 'test.server', SITE_COMMANDS: [] }), // 沒有工地設定：不能傳送過去挑
        override(buildMode.BUILD_CONFIG, { crashRestartMs: 10 })
    ];
    buildMode.useBlueprint(null);
    try {
        const bot = buildBot();
        bot.game = { dimension: 'the_nether' }; // 兩個投影都不在 BOT 所在的維度
        const replies = await runOptionsToEnd(bot, { all: true });
        await new Promise((r) => setTimeout(r, 50)); // 如果會自動重來，這段時間就會重新開始
        assert.ok(!buildMode.isBuildRunning());
        assert.strictEqual(replies.length, 1);
        assert.match(replies[0], /讀不到藍圖，先停下：有 2 個投影開著.*bp load/);
    } finally {
        restores.forEach((r) => r());
    }
});

test('bp test 參數錯誤不開工；建築中再下 test 會擋', async () => {
    const replies = [];
    let stopped = 0;
    const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => { stopped += 1; } };
    await handleBuildCommand({}, 'test 鑽石 3', hooks);
    assert.match(replies.pop(), /不認得「鑽石」/);
    const restore = override(buildMode, { isBuildRunning: () => true });
    try {
        await handleBuildCommand({}, 'test 3', hooks);
        assert.match(replies.pop(), /已經在跑/);
    } finally {
        restore();
    }
    assert.strictEqual(stopped, 0);
});
