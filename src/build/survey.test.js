const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { surveyOffset, describeOffset } = require('./survey');

/** 藍圖：一排漏斗、箱子、中繼器（加一堆石頭當地板）。 */
function blueprint() {
    const blocks = new Map();
    const add = (x, y, z, name) => blocks.set(`${x},${y},${z}`, { pos: new Vec3(x, y, z), name });
    for (let x = 0; x < 10; x++) {
        add(x, 0, 0, 'stone');
        add(x, 1, 0, x % 2 ? 'hopper' : 'repeater');
        add(x, 2, 0, 'chest');
    }
    return { blocks };
}

/** 現場：藍圖整個平移 (dx,dy,dz) 蓋好，其他地方是地形石頭。 */
function world(bp, shift, extra = {}) {
    const at = new Map(Object.entries(extra));
    for (const t of bp.blocks.values()) at.set(`${t.pos.x + shift[0]},${t.pos.y + shift[1]},${t.pos.z + shift[2]}`, t.name);
    return { blockAt: (p) => ({ name: at.get(`${p.x},${p.y},${p.z}`) || (p.y < 0 ? 'stone' : 'air') }) };
}

test('surveyOffset：現場整個高 3 格 → 回報 dy=3；位置對的、空地都不報', () => {
    const bp = blueprint();
    const up = surveyOffset(world(bp, [0, 3, 0]), bp);
    assert.deepStrictEqual({ dx: up.dx, dy: up.dy, dz: up.dz }, { dx: 0, dy: 3, dz: 0 });
    assert.strictEqual(up.base, 0);
    assert.strictEqual(describeOffset(up), '高 3 格');
    assert.strictEqual(describeOffset({ dx: -1, dy: -2, dz: 2 }), '低 2 格、偏西 1 格、偏南 2 格');

    assert.strictEqual(surveyOffset(world(bp, [0, 0, 0]), bp), null);                     // 對齊
    assert.strictEqual(surveyOffset({ blockAt: () => ({ name: 'air' }) }, bp), null);       // 空地
    assert.strictEqual(surveyOffset({ blockAt: () => ({ name: 'stone' }) }, bp), null);     // 整片石頭（地形）不算
});

test('looksHidden：不常見的方塊一個都沒對上、幾乎全是石頭 → 像是還沒收到真的方塊；有對上的、空地都不算', () => {
    const { looksHidden } = require('./survey');
    const bp = blueprint(); // 20 格不常見的方塊（漏斗、中繼器、箱子）
    assert.strictEqual(looksHidden({ blockAt: () => ({ name: 'stone' }) }, bp), true);
    assert.strictEqual(looksHidden({ blockAt: () => ({ name: 'air' }) }, bp), false);
    assert.strictEqual(looksHidden(world(bp, [0, 0, 0]), bp), false);
});

test('inspectFresh：像是還沒收到真的方塊就照工地設定重新傳送一次再比對', async () => {
    const config = require('../../config');
    const site = require('./site');
    const shard = require('../core/shard');
    const bp = blueprint();
    let real = false;
    const bot = { blockAt: (p) => (real ? world(bp, [0, 0, 0]).blockAt(p) : { name: 'stone' }), chat: (text) => { if (text.startsWith('/homes')) real = true; } };
    const saved = { cmds: config.BUILD.SITE_COMMANDS, wait: site.SITE_CONFIG.chunkWaitMs, read: shard.currentShard, file: process.env.MC_BOT_BUILD_SITE_FILE };
    config.BUILD.SITE_COMMANDS = [{ cmd: '/homes site', wait: 0.01 }];
    site.SITE_CONFIG.chunkWaitMs = 1;
    shard.currentShard = () => null;
    process.env.MC_BOT_BUILD_SITE_FILE = require('path').join(require('os').tmpdir(), `inspect-fresh-${process.pid}.json`);
    const says = [];
    const origLog = console.log;
    console.log = () => { };
    try {
        const report = await site.inspectFresh(bot, bp, () => true, (t) => says.push(t));
        assert.strictEqual(report.alignment.matched, bp.blocks.size);
        assert.match(says[0], /重新傳送一次/);
    } finally {
        console.log = origLog;
        config.BUILD.SITE_COMMANDS = saved.cmds;
        site.SITE_CONFIG.chunkWaitMs = saved.wait;
        shard.currentShard = saved.read;
        process.env.MC_BOT_BUILD_SITE_FILE = saved.file;
    }
});
