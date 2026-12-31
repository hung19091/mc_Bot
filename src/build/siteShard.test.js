const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vec3 } = require('vec3');
const config = require('../../config');
const siteShard = require('./siteShard');
const site = require('./site');
const shard = require('../core/shard');
const { handleSiteShard } = require('./buildCommands');

/** 每個測試用自己的存檔，結束還原。 */
function withFile(fn) {
    return async () => {
        const saved = process.env.MC_BOT_BUILD_SITE_FILE;
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-shard-'));
        process.env.MC_BOT_BUILD_SITE_FILE = path.join(dir, 'build-site.json');
        const savedCommands = config.BUILD.SITE_COMMANDS;
        const savedWait = config.TELEPORT_WAIT_MS;
        const savedRead = shard.currentShard;
        const origLog = console.log;
        console.log = () => { };
        try {
            await fn();
        } finally {
            console.log = origLog;
            process.env.MC_BOT_BUILD_SITE_FILE = saved;
            config.BUILD.SITE_COMMANDS = savedCommands;
            config.TELEPORT_WAIT_MS = savedWait;
            shard.currentShard = savedRead;
        }
    };
}

const bp = { dimension: 'overworld', min: new Vec3(0, 0, 0), max: new Vec3(10, 5, 10) };

test('siteCommands：bp ts 設了就換掉 /ts 那步（沒有就補在最前面）；沒設照 SITE_COMMANDS', withFile(() => {
    const commands = [{ cmd: '/ts 97', wait: 12 }, { cmd: '/homes HIRO' }];
    assert.deepStrictEqual(siteShard.siteCommands(commands), commands);
    config.BUILD.SITE_COMMANDS = [{ cmd: '/homes HIRO' }];
    assert.strictEqual(siteShard.siteShard(), null); // SITE_COMMANDS 沒寫 /ts、也沒 bp ts：不切分流
    config.BUILD.SITE_COMMANDS = commands;
    assert.strictEqual(siteShard.siteShard(), 97);

    assert.deepStrictEqual(siteShard.setSiteShard(12), { ok: true });
    assert.strictEqual(siteShard.siteShard(), 12);
    assert.deepStrictEqual(siteShard.siteCommands(commands), [{ cmd: '/ts 12', wait: 12 }, { cmd: '/homes HIRO' }]);
    assert.deepStrictEqual(siteShard.siteCommands([{ cmd: '/homes HIRO' }]), [{ cmd: '/ts 12', wait: 10 }, { cmd: '/homes HIRO' }]);

    siteShard.setSiteShard(null);
    assert.strictEqual(siteShard.savedShard(), null);
    assert.strictEqual(siteShard.siteShard(), 97);
}));

test('isAtSite：同一個座標但側邊欄是別的分流不算在工地；讀不到分流照舊算', withFile(() => {
    siteShard.setSiteShard(12);
    const bot = { entity: { position: new Vec3(5, 1, 5) }, game: { dimension: 'overworld' } };
    shard.currentShard = () => 97;
    assert.strictEqual(site.isAtSite(bot, bp), false);
    shard.currentShard = () => 12;
    assert.strictEqual(site.isAtSite(bot, bp), true);
    shard.currentShard = () => null;
    assert.strictEqual(site.isAtSite(bot, bp), true);
}));

test('travelToSite：bp ts 設的分流蓋掉 SITE_COMMANDS 的 /ts，在同座標的別的分流也會切過去', withFile(async () => {
    config.TELEPORT_WAIT_MS = 1;
    config.BUILD.SITE_COMMANDS = [{ cmd: '/ts 97', wait: 0.01 }, { cmd: '/homes HIRO', wait: 0.01 }];
    siteShard.setSiteShard(12);
    let now = 97;
    shard.currentShard = () => now;
    const chats = [];
    const bot = {
        entity: { position: new Vec3(5, 1, 5) }, game: { dimension: 'overworld' },
        chat: (text) => {
            chats.push(text);
            if (text === '/ts 12') now = 12;
        }
    };
    const saved = shard.ensureShard;
    shard.ensureShard = async (b, want) => { b.chat(`/ts ${want}`); return { ok: true }; };
    try {
        assert.deepStrictEqual(await site.travelToSite(bot, bp, () => true), { ok: true, traveled: true });
        assert.deepStrictEqual(chats, ['/ts 12', '/homes HIRO']);
    } finally {
        shard.ensureShard = saved;
    }
}));

test('bp ts：設定、這裡、清除、看目前、寫錯', withFile(() => {
    config.BUILD.SITE_COMMANDS = [{ cmd: '/ts 97' }];
    const bot = {};
    assert.match(handleSiteShard(bot, ''), /97（照 SITE_COMMANDS）/);
    assert.match(handleSiteShard(bot, '37'), /改成 37/);
    assert.strictEqual(siteShard.siteShard(), 37);
    assert.match(handleSiteShard(bot, ''), /37（bp ts 設的）/);
    shard.currentShard = () => 5;
    assert.match(handleSiteShard(bot, '這裡'), /改成 5/);
    shard.currentShard = () => null;
    assert.match(handleSiteShard(bot, 'here'), /讀不到/);
    assert.match(handleSiteShard(bot, 'abc'), /要寫數字/);
    assert.match(handleSiteShard(bot, '清除'), /已清除/);
    assert.strictEqual(siteShard.siteShard(), 97);
}));

test('isAtSiteForSure：設了工地分流、側邊欄讀不到（剛登入、聽音樂盒）→ 等一下，還是讀不到就不算在工地', withFile(async () => {
    siteShard.setSiteShard(37);
    const bot = { entity: { position: new Vec3(5, 1, 5) }, game: { dimension: 'overworld' }, scoreboard: {} };
    let now = null;
    shard.currentShard = () => now;
    assert.strictEqual(await site.isAtSiteForSure(bot, bp, () => true, { shardWaitMs: 50 }), false);
    setTimeout(() => { now = 37; }, 30); // 等的時候側邊欄出來了
    assert.strictEqual(await site.isAtSiteForSure(bot, bp, () => true, { shardWaitMs: 2000 }), true);
    now = 88;
    assert.strictEqual(await site.isAtSiteForSure(bot, bp, () => true, { shardWaitMs: 50 }), false);
    siteShard.setSiteShard(null);
    config.BUILD.SITE_COMMANDS = [{ cmd: '/homes HIRO' }];
    now = null;
    assert.strictEqual(await site.isAtSiteForSure(bot, bp, () => true, { shardWaitMs: 50 }), true); // 沒設工地分流：只看座標
}));
