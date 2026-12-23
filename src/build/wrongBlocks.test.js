// 蓋錯的格子（bp wrong）：比對、由近到遠、私訊格式、bp check 的提醒。
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const wrongBlocks = require('./wrongBlocks');
const site = require('./site');
const buildMode = require('./buildMode');
const { handleBuildCommand } = require('./buildCommands');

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
    assert.match(report.text, /^🧱 蓋錯 12 格（全部印在小黑窗），最近的：\(11,0,0\)要音階盒是石頭、\(10,0,0\)要音階盒是石頭、/);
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
        assert.match(text, /\(1,0,0\)中繼器朝西要朝東/);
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

test('bp wrong／bp 錯：在工地回座標，不在工地只回距離', async () => {
    const bp = fakeBlueprint([{ pos: new Vec3(1, 0, 0), name: 'glass' }]);
    const saved = { getBlueprint: buildMode.getBlueprint };
    buildMode.getBlueprint = () => bp;
    const origLog = console.log;
    console.log = () => { };
    try {
        const replies = [];
        const hooks = { reply: (t) => replies.push(t), stopOtherModes: () => { throw new Error('不該停其他模式'); } };
        await handleBuildCommand(fakeBot({ '1,0,0': { name: 'dirt' } }), 'wrong', hooks);
        assert.match(replies.pop(), /蓋錯 1 格，最近的：\(1,0,0\)要玻璃是泥土/);
        await handleBuildCommand(fakeBot({}, { position: new Vec3(900, 64, 0) }), '錯', hooks);
        assert.match(replies.pop(), /離藍圖 \d+ 格/);
    } finally {
        console.log = origLog;
        Object.assign(buildMode, saved);
    }
});
