// 開著的投影不只一個：照工地設定傳送過去，選離 BOT 最近的那個。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const nbt = require('prismarine-nbt');
const { Vec3 } = require('vec3');
const config = require('../../config');
const site = require('./site');
const buildMode = require('./buildMode');

/** 一格玻璃的 .litematic。 */
function writeGlass(file) {
    const root = nbt.comp({
        Version: nbt.int(7),
        Metadata: nbt.comp({ Name: nbt.string('glass'), Author: nbt.string('test') }),
        Regions: nbt.comp({
            R: nbt.comp({
                Position: nbt.comp({ x: nbt.int(0), y: nbt.int(0), z: nbt.int(0) }),
                Size: nbt.comp({ x: nbt.int(1), y: nbt.int(1), z: nbt.int(1) }),
                BlockStatePalette: { type: 'list', value: { type: 'compound', value: [{ Name: nbt.string('minecraft:air') }, { Name: nbt.string('minecraft:glass') }] } },
                BlockStates: { type: 'longArray', value: [[0, 1]] }
            })
        })
    }, '');
    fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(root)));
}

function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choose-bp-'));
    for (const name of ['farm', 'old_song', 'far_song']) writeGlass(path.join(dir, `${name}.litematic`));
    const placement = (name, origin) => ({ schematic: path.join(dir, `${name}.litematic`), origin, enabled: true, placements: [] });
    fs.writeFileSync(path.join(dir, 'litematica_test.server_dim_minecraft_overworld.json'),
        JSON.stringify({ placements: { placements: [placement('farm', [100, 64, 100])] } }));
    fs.writeFileSync(path.join(dir, 'litematica_test.server_dim_minecraft_the_end.json'),
        JSON.stringify({ placements: { placements: [placement('old_song', [5000, 50, 5000]), placement('far_song', [9000, 50, 9000])] } }));
    return dir;
}

function withSetup(fn) {
    return async () => {
        const dir = setup();
        const saved = { BUILD: { ...config.BUILD }, run: site.runSiteCommands };
        Object.assign(config.BUILD, { LITEMATICA_CONFIG_DIR: dir, LITEMATICA_WORLD: 'test.server', SITE_COMMANDS: [{ cmd: '/homes site' }] });
        buildMode.useBlueprint(null);
        const origLog = console.log;
        console.log = () => { };
        try {
            await fn();
        } finally {
            console.log = origLog;
            Object.assign(config.BUILD, saved.BUILD);
            site.runSiteCommands = saved.run;
            buildMode.useBlueprint(null); // 連記住的關鍵字一起清掉
        }
    };
}

test('好幾個投影開著：先傳送到工地，選 BOT 所在維度裡最近的那個，之後都用它', withSetup(async () => {
    const bot = { game: { dimension: 'the_end' }, entity: { position: new Vec3(0, 50, 0) } };
    let traveled = 0;
    let stopped = 0;
    site.runSiteCommands = async (b) => {
        traveled += 1;
        b.game.dimension = 'minecraft:overworld';
        b.entity.position = new Vec3(110, 64, 105); // 傳送到工地：farm 旁邊
        return { ok: true };
    };
    const says = [];
    const bp = await buildMode.reloadBlueprint('', { dimension: 'the_end', bot, say: (t) => says.push(t), beforeTravel: () => { stopped += 1; } });
    assert.strictEqual(bp.file, 'farm.litematic');
    assert.strictEqual(traveled, 1);
    assert.strictEqual(stopped, 1);
    assert.match(says[0], /有 3 個投影開著/);
    assert.match(says[1], /選了離工地最近的 farm\.litematic/);

    // 記住了：再讀一次不用再傳送
    const again = await buildMode.reloadBlueprint('', { dimension: 'the_end', bot });
    assert.strictEqual(again.file, 'farm.litematic');
    assert.strictEqual(traveled, 1);
}));

test('傳送到工地後附近沒有投影，或沒設 SITE_COMMANDS：照舊請主人 bp load 指定', withSetup(async () => {
    const bot = { game: { dimension: 'the_nether' }, entity: { position: new Vec3(0, 50, 0) } };
    site.runSiteCommands = async () => ({ ok: true }); // 傳送了但還在地獄
    await assert.rejects(buildMode.reloadBlueprint('', { dimension: 'the_nether', bot }), /沒有投影.*bp load/);

    config.BUILD.SITE_COMMANDS = [];
    site.runSiteCommands = async () => { throw new Error('不該傳送'); };
    await assert.rejects(buildMode.reloadBlueprint('', { dimension: 'the_nether', bot }), /有 3 個投影開著.*bp load/);
}));
