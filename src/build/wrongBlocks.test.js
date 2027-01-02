// 蓋錯的格子（bp wrong）：比對、由近到遠、私訊格式、bp check 的提醒。
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const wrongBlocks = require('./wrongBlocks');
const site = require('./site');
const buildMode = require('./buildMode');
const { handleBuildCommand } = require('./buildCommands');
require('../core/itemNames').setItemNames({}); // 方塊中文名稱不讀這台電腦的遊戲檔，測試結果跟有沒有裝遊戲無關

const key = (p) => `${p.x},${p.y},${p.z}`;

function fakeBlueprint(cells) {
    const blocks = new Map(cells.map((c) => [key(c.pos), { props: {}, ...c }]));
    return {
        file: 'test.litematic', dimension: 'overworld', placement: { origin: [0, 0, 0] },
        min: new Vec3(0, 0, 0), max: new Vec3(20, 5, 20), blocks,
        at: (x, y, z) => blocks.get(`${x},${y},${z}`) || null
    };
}

/** world：座標 → 方塊；沒寫的是空氣；unloaded 裡的座標回 null（沒載入）。 */
function fakeBot(world, { unloaded = [], position = new Vec3(0, 0, 0) } = {}) {
    return {
        game: { dimension: 'overworld' },
        entity: { position },
        blockAt(pos) {
            if (unloaded.includes(key(pos))) return null;
            return { name: 'air', ...world[key(pos)], position: pos };
        }
    };
}

const repeater = (facing) => ({ name: 'repeater', getProperties: () => ({ facing, delay: 1 }) });

test('surveyWrongBlocks：只算現場是別的方塊的；空氣（還沒蓋）、對的、沒載入的不算', () => {
    const bp = fakeBlueprint([
        { pos: new Vec3(1, 0, 0), name: 'note_block' },  // 對
        { pos: new Vec3(2, 0, 0), name: 'note_block' },  // 還沒蓋
        { pos: new Vec3(3, 0, 0), name: 'note_block' },  // 被石頭佔住
        { pos: new Vec3(4, 0, 0), name: 'glass' },       // 沒載入
        { pos: new Vec3(5, 0, 0), name: 'repeater', props: { facing: 'east' } },  // 方向錯
        { pos: new Vec3(6, 0, 0), name: 'repeater', props: { facing: 'north' } }  // 方向對
    ]);
    const bot = fakeBot({
        '1,0,0': { name: 'note_block' },
        '3,0,0': { name: 'stone' },
        '5,0,0': repeater('north'),
        '6,0,0': repeater('north')
    }, { unloaded: ['4,0,0'] });
    const { wrong, unloaded } = wrongBlocks.surveyWrongBlocks(bot, bp);
    assert.strictEqual(unloaded, 1);
    assert.deepStrictEqual(wrong.map((w) => [key(w.pos), w.want, w.current, w.facing && w.facing.now]), [
        ['3,0,0', 'note_block', 'stone', undefined],
        ['5,0,0', 'repeater', 'repeater', 'north']
    ]);
});

test('reportWrongBlocks：由近到遠、私訊只列前 10 格、中文名稱', () => {
    const cells = [];
    const world = {};
    for (let x = 0; x < 12; x++) {
        cells.push({ pos: new Vec3(x, 0, 0), name: 'note_block' });
        world[`${x},0,0`] = { name: 'stone' };
    }
    const bot = fakeBot(world, { position: new Vec3(11.5, 0, 0.5) }); // 站在最後一格旁邊
    const logs = [];
    const origLog = console.log;
    console.log = (text) => logs.push(text);
    let report;
    try {
        report = wrongBlocks.reportWrongBlocks(bot, fakeBlueprint(cells));
    } finally {
        console.log = origLog;
    }
    assert.strictEqual(report.count, 12);
    assert.match(report.text, /^🧱 蓋錯 12 格（全部印在小黑窗），最近的：\(11,0,0\)藍圖是音階盒（現在是石頭）、\(10,0,0\)藍圖是音階盒（現在是石頭）、/);
    assert.doesNotMatch(report.text, /\(1,0,0\)/); // 最遠的兩格沒列在私訊
    assert.strictEqual(logs.filter((l) => l.includes('🧱 (')).length, 12); // 小黑窗全部印
});

test('reportWrongBlocks：沒有蓋錯；中繼器方向的格式', () => {
    const bp = fakeBlueprint([{ pos: new Vec3(1, 0, 0), name: 'repeater', props: { facing: 'east' } }]);
    const origLog = console.log;
    console.log = () => { };
    try {
        assert.strictEqual(wrongBlocks.reportWrongBlocks(fakeBot({}), bp).text, '🧱 沒有蓋錯的格子。');
        const text = wrongBlocks.reportWrongBlocks(fakeBot({ '1,0,0': repeater('west') }), bp).text;
        assert.match(text, /\(1,0,0\)藍圖是中繼器朝東（現在朝西）/);
    } finally {
        console.log = origLog;
    }
});

test('bp check 會提醒蓋錯幾格；沒蓋錯就不提', () => {
    const bp = fakeBlueprint([{ pos: new Vec3(1, 0, 0), name: 'glass' }, { pos: new Vec3(2, 0, 0), name: 'glass' }]);
    const bad = site.describeInspect(site.inspect(fakeBot({ '1,0,0': { name: 'glass' }, '2,0,0': { name: 'dirt' } }), bp));
    assert.match(bad, /蓋錯 1 格（BOT 不拆，私訊 bp wrong 看座標）/);
    const good = site.describeInspect(site.inspect(fakeBot({ '1,0,0': { name: 'glass' } }), bp));
    assert.doesNotMatch(good, /蓋錯/);
});

test('bp wrong／bp 錯：在工地回座標；不在工地、建築模式又在跑就只回距離', async () => {
    const bp = fakeBlueprint([{ pos: new Vec3(1, 0, 0), name: 'glass' }]);
    const saved = { getBlueprint: buildMode.getBlueprint, isBuildRunning: buildMode.isBuildRunning };
    buildMode.getBlueprint = () => bp;
    const origLog = console.log;
    console.log = () => { };
    try {
        const replies = [];
        const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => { throw new Error('不該停其他模式'); } };
        await handleBuildCommand(fakeBot({ '1,0,0': { name: 'dirt' } }), 'wrong', hooks);
        assert.match(replies.pop(), /蓋錯 1 格，最近的：\(1,0,0\)藍圖是玻璃（現在是泥土）/);
        buildMode.isBuildRunning = () => true;
        await handleBuildCommand(fakeBot({}, { position: new Vec3(900, 64, 0) }), '錯', hooks);
        assert.match(replies.pop(), /離藍圖 \d+ 格.*建築模式進行中/);
    } finally {
        console.log = origLog;
        Object.assign(buildMode, saved);
    }
});

test('surveyShortage：每種方塊還缺幾個（還沒蓋＋蓋錯），不限 BOT 會不會放；對的、方向不對、沒載入的不算缺', () => {
    const bp = fakeBlueprint([
        { pos: new Vec3(1, 0, 0), name: 'note_block' },  // 空氣 → 還沒蓋
        { pos: new Vec3(2, 0, 0), name: 'note_block' },  // 石頭 → 蓋錯
        { pos: new Vec3(3, 0, 0), name: 'note_block' },  // 對
        { pos: new Vec3(4, 0, 0), name: 'red_bed' }, // BOT 不會放，還沒蓋
        { pos: new Vec3(5, 0, 0), name: 'repeater', props: { facing: 'east' } }, // 方向不對：不用多拿材料
        { pos: new Vec3(6, 0, 0), name: 'glass' }        // 沒載入
    ]);
    const bot = fakeBot({ '2,0,0': { name: 'stone' }, '3,0,0': { name: 'note_block' }, '5,0,0': repeater('west') }, { unloaded: ['6,0,0'] });
    const { list, unloaded } = wrongBlocks.surveyShortage(bot, bp);
    assert.strictEqual(unloaded, 1);
    assert.deepStrictEqual(list, [
        { block: 'note_block', missing: 1, wrong: 1, buildable: true, creative: false },
        { block: 'red_bed', missing: 1, wrong: 0, buildable: false, creative: false }
    ]);
});

test('describeShortage：多的排前面、BOT 不會放的後面寫「要你蓋」；太長分成好幾則，超過則數就說還有幾種；全部小黑窗都印', () => {
    const logs = [];
    const origLog = console.log;
    console.log = (text) => logs.push(text);
    try {
        const list = [
            { block: 'cobblestone', missing: 10, wrong: 2, buildable: true },
            { block: 'red_bed', missing: 3, wrong: 0, buildable: false },
            { block: 'structure_void', missing: 5, wrong: 0, buildable: false, creative: true }
        ];
        const itemNames = require('../core/itemNames');
        itemNames.setItemNames({ red_bed: '紅色床', structure_void: '結構空位' }); // 自己的名稱表沒有的用遊戲的繁中名稱
        try {
            // 結構空位這種生存拿不到的標「生存拿不到」，不是「要你蓋」
            assert.deepStrictEqual(wrongBlocks.describeShortage({ list, unloaded: 0 }), ['📋 還缺 3 種、共 20 個：鵝卵石 12（蓋錯 2）、紅色床 3（要你蓋）、結構空位 5（生存拿不到）']);
        } finally {
            itemNames.setItemNames({});
        }
        assert.deepStrictEqual(wrongBlocks.describeShortage({ list: [], unloaded: 4 }), ['📋 藍圖的方塊都蓋好了，不用補貨（另有 4 格沒載入，沒算到）。']);

        const many = Array.from({ length: 30 }, (_, i) => ({ block: `block_number_${i}`, missing: 30 - i, wrong: 0, buildable: false }));
        logs.length = 0;
        const messages = wrongBlocks.describeShortage({ list: many, unloaded: 0 }, { maxChars: 120, maxMessages: 2 });
        assert.strictEqual(messages.length, 2);
        assert.ok(messages.every((m) => m.length <= 140));
        assert.match(messages[1], /^📋 （續）/);
        assert.match(messages[1], /…還有 \d+ 種（看小黑窗）$/);
        assert.strictEqual(logs.filter((l) => l.includes('🙋 BOT 不會放')).length, 30);
    } finally {
        console.log = origLog;
    }
});

test('bp check：私訊吻合度、蓋錯幾格，再列出每種還缺幾個', async () => {
    const bp = fakeBlueprint([{ pos: new Vec3(1, 0, 0), name: 'glass' }, { pos: new Vec3(2, 0, 0), name: 'glass' }, { pos: new Vec3(3, 0, 0), name: 'sand' }]);
    bp.counts = { glass: 2, sand: 1 };
    const saved = { getBlueprint: buildMode.getBlueprint };
    buildMode.getBlueprint = () => bp;
    const origLog = console.log;
    console.log = () => { };
    try {
        const replies = [];
        await handleBuildCommand(fakeBot({ '1,0,0': { name: 'glass' }, '2,0,0': { name: 'dirt' } }), 'check', { reply: (t) => replies.push(t), stopOtherModes: () => { } });
        assert.deepStrictEqual(replies, [
            '🔍 全部方塊吻合 1/3（33%）｜蓋錯 1 格（BOT 不拆，bp wrong 看座標）',
            '📋 還缺 2 種、共 2 個：玻璃 1（蓋錯 1）、沙子 1'
        ]);
    } finally {
        console.log = origLog;
        Object.assign(buildMode, saved);
    }
});
