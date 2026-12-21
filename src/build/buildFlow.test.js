// 建築模式的流程測試：放方塊、調音、材料站、到工地、全部蓋的一輪一輪、bp 指令。
// 都用假的 bot（只模擬用得到的方法），不連伺服器。
const test = require('node:test');
const assert = require('node:assert');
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

const key = (p) => `${p.x},${p.y},${p.z}`;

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

// ---------- 材料站 ----------

function stationBot({ y = 46, boxItems = 100 } = {}) {
    const bot = worldBot({ '3,45,7': { name: 'blue_shulker_box', boundingBox: 'block' } }, []);
    bot.entity.position = new Vec3(0, y, 0);
    bot.findBlocks = () => [new Vec3(3, 40, 7)];
    bot.boxItems = boxItems;
    return bot;
}

test('材料站：傳送後找樣品、開界伏盒拿需要的數量', async () => {
    const restoreConfig = override(config, { TELEPORT_WAIT_MS: 1 });
    const restoreChest = override(signChest, {
        runChestTransaction: async (bot, box, { work, isDone }) => {
            assert.strictEqual(box.name, 'blue_shulker_box');
            const window = {
                containerItems: () => [{ name: 'note_block', count: bot.boxItems }],
                withdraw: async (id, meta, count) => { bot.items.push({ name: 'note_block', count }); bot.boxItems -= count; }
            };
            const abort = await work(window, 1);
            if (abort) return { ok: false, reason: abort };
            return { ok: isDone() };
        }
    });
    try {
        const bot = stationBot();
        assert.deepStrictEqual(await materials.fetchMaterial(bot, 'note_block', 70, () => true), { ok: true, got: 70 });
        assert.deepStrictEqual(bot.chats, [config.BUILD.MATERIAL_STATION.warp]);
        assert.strictEqual(materials.countItem(bot, 'note_block'), 70);

        const empty = stationBot({ boxItems: 0 });
        const result = await materials.fetchMaterial(empty, 'note_block', 10, () => true);
        assert.strictEqual(result.ok, false);
        assert.match(result.reason, /空了/);
    } finally {
        restoreChest();
        restoreConfig();
    }
});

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
function fakeBuildSite({ cells, bad = [], perTrip = 3, buildOk = true }) {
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
                    if (!buildOk || bad.includes(t.pos.x)) return { ok: false, reason: '放不下去' };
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
    const bot = worldBot();
    bot.entity.position = new Vec3(0, 2, 0);
    bot.physics = { gravity: 0.08 };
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

// ---------- bp 指令 ----------

test('bp status：沒在跑、在跑時的回覆', async () => {
    const replies = [];
    const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => { } };
    await handleBuildCommand({}, 'status', hooks);
    assert.match(replies.pop(), /沒在跑/);
});

test('bp check：不在工地時只回報距離，不比對', async () => {
    const bp = fakeBlueprint();
    const restore = override(buildMode, { getBlueprint: () => bp });
    try {
        const bot = worldBot();
        bot.game = { dimension: 'overworld' };
        bot.entity.position = new Vec3(500, 64, 0);
        const replies = [];
        await handleBuildCommand(bot, 'check', { reply: (t) => replies.push(t), stopOtherModes: () => { } });
        assert.match(replies.join(''), /我在 overworld，離藍圖 489 格/);
    } finally {
        restore();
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
