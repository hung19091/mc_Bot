// 不掉進虛空：落地前先確認底下有地板、切分流到虛空馬上傳送逃出來。
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const config = require('../../config');
const { installFlightTracker } = require('../task/flight');
const hover = require('./hover');
const site = require('./site');

const key = (x, y, z) => `${x},${y},${z}`;

/**
 * 假 bot：solid 是實心方塊的座標，其他是空氣（世界 y 0~255，像終界）。
 * 一直送 physicsTick（飛行一 tick 一 tick 走）；能不能飛由 fly 決定。
 */
function voidBot({ solid = [], start, fly = true }) {
    const set = new Set(solid.map(([x, y, z]) => key(x, y, z)));
    const bot = new EventEmitter();
    bot.setMaxListeners(50);
    Object.assign(bot, {
        _client: new EventEmitter(),
        game: { minY: 0, dimension: 'the_end' },
        physics: { gravity: 0.08 },
        entity: { position: start.clone(), velocity: new Vec3(0, 0, 0), onGround: false },
        chats: [],
        chat(text) { this.chats.push(text); },
        blockAt(pos) {
            const p = pos.floored();
            if (Math.abs(p.x) > 60 || Math.abs(p.z) > 60) return null;
            const isSolid = set.has(key(p.x, p.y, p.z));
            return { name: isSolid ? 'end_stone' : 'air', boundingBox: isSolid ? 'block' : 'empty', position: p };
        }
    });
    bot._client.write = () => { };
    installFlightTracker(bot);
    if (fly) bot._client.emit('abilities', { flags: 0x04 });
    const ticker = setInterval(() => bot.emit('physicsTick'), 1);
    bot.stop = () => clearInterval(ticker);
    return bot;
}

function platform(x0, x1, y, z0, z1) {
    const cells = [];
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) cells.push([x, y, z]);
    return cells;
}

function quiet(fn) {
    const orig = console.log;
    console.log = () => { };
    return Promise.resolve().then(fn).finally(() => { console.log = orig; });
}

test('floorBelow：地板、虛空、沒載入、已經在世界底下', () => {
    const bot = voidBot({ solid: [[0, 10, 0]], start: new Vec3(0.5, 15, 0.5) });
    try {
        assert.deepStrictEqual(hover.floorBelow(bot, new Vec3(0.5, 15, 0.5)), { feetY: 11 });
        assert.deepStrictEqual(hover.floorBelow(bot, new Vec3(0.5, 11, 0.5)), { feetY: 11 }); // 剛好站在上面
        assert.strictEqual(hover.floorBelow(bot, new Vec3(3.5, 15, 0.5)), null);
        assert.strictEqual(hover.isOverVoid(bot, new Vec3(3.5, 15, 0.5)), true);
        assert.deepStrictEqual(hover.floorBelow(bot, new Vec3(100.5, 15, 0.5)), { unknown: true });
        assert.strictEqual(hover.floorBelow(bot, new Vec3(0.5, -70, 0.5)), null);
    } finally {
        bot.stop();
    }
});

test('落地：底下 3 格內有地板就直接關掉飛行', async () => {
    const bot = voidBot({ solid: platform(-2, 2, 10, -2, 2), start: new Vec3(0.5, 13, 0.5) });
    try {
        assert.ok(hover.beginHover(bot));
        bot.entity.onGround = true;
        const result = await quiet(() => hover.endHover(bot));
        assert.deepStrictEqual(result, { landed: true });
        assert.strictEqual(bot.physics.gravity, 0.08);
        assert.deepStrictEqual(bot.entity.position, new Vec3(0.5, 13, 0.5)); // 沒有先飛去別的地方
        assert.strictEqual(hover.isHovering(bot), false);
    } finally {
        bot.stop();
    }
});

test('落地：地板在 10 格下面，先往下飛到地板上方再關（不摔傷）', async () => {
    const bot = voidBot({ solid: platform(-2, 2, 10, -2, 2), start: new Vec3(0.5, 21, 0.5) });
    try {
        assert.ok(hover.beginHover(bot));
        bot.entity.onGround = true;
        await quiet(() => hover.endHover(bot));
        assert.ok(bot.entity.position.y <= 11.5 + 1e-6, `還在 ${bot.entity.position.y}`);
        assert.strictEqual(bot.physics.gravity, 0.08);
    } finally {
        bot.stop();
    }
});

test('落地：底下是虛空，先飛到旁邊有地板的地方再關飛行', async () => {
    // 地板在東邊 x=5~7，BOT 浮在 x=0 的虛空上
    const bot = voidBot({ solid: platform(5, 7, 10, -1, 1), start: new Vec3(0.5, 12, 0.5) });
    try {
        assert.ok(hover.beginHover(bot));
        bot.entity.onGround = true;
        const result = await quiet(() => hover.endHover(bot));
        assert.deepStrictEqual(result, { landed: true });
        assert.ok(hover.hasFloor(bot, bot.entity.position), `落在 ${bot.entity.position}，底下沒地板`);
        assert.strictEqual(bot.physics.gravity, 0.08);
    } finally {
        bot.stop();
    }
});

test('落地：底下是虛空、附近也沒地板 → 不關飛行繼續浮著，被傳送到有地板的地方才落地', async () => {
    const saved = { ...hover.HOVER_CONFIG };
    Object.assign(hover.HOVER_CONFIG, { teleportSettleMs: 10 });
    const bot = voidBot({ solid: platform(40, 42, 10, -1, 1), start: new Vec3(0.5, 12, 0.5) });
    try {
        assert.ok(hover.beginHover(bot));
        bot.entity.onGround = true;
        const result = await quiet(() => hover.endHover(bot));
        assert.strictEqual(result.landed, false);
        assert.strictEqual(bot.physics.gravity, 0); // 重力沒打開，不會掉下去
        assert.strictEqual(hover.isHovering(bot), true);

        // 受傷撤退的 /warp 把 BOT 傳送到有地板的地方
        bot.entity.position = new Vec3(41.5, 11, 0.5);
        await quiet(async () => {
            bot.emit('forcedMove');
            const end = Date.now() + 2000;
            while (hover.isHovering(bot) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
        });
        assert.strictEqual(hover.isHovering(bot), false);
        assert.strictEqual(bot.physics.gravity, 0.08);
    } finally {
        Object.assign(hover.HOVER_CONFIG, saved);
        bot.stop();
    }
});

test('落地：浮著等傳送時又開始飛，就不會在傳送後被關掉飛行', async () => {
    const saved = { ...hover.HOVER_CONFIG };
    Object.assign(hover.HOVER_CONFIG, { teleportSettleMs: 10 });
    const bot = voidBot({ solid: [], start: new Vec3(0.5, 12, 0.5) });
    try {
        assert.ok(hover.beginHover(bot));
        await quiet(() => hover.endHover(bot));
        assert.ok(hover.beginHover(bot)); // 建築接著飛
        bot.emit('forcedMove');
        await new Promise((r) => setTimeout(r, 50));
        assert.strictEqual(hover.isHovering(bot), true);
        assert.strictEqual(bot.physics.gravity, 0);
    } finally {
        Object.assign(hover.HOVER_CONFIG, saved);
        bot.stop();
    }
});

test('前往工地：/ts 後掉進虛空，不等滿秒數馬上送 /homes；這段時間受傷撤退不插手', async () => {
    const restore = { cmds: config.BUILD.SITE_COMMANDS };
    config.BUILD.SITE_COMMANDS = [{ cmd: '/ts 97', wait: 5 }, { cmd: '/homes HIRO_NAGA', wait: 0.05 }];
    const bot = voidBot({ solid: platform(-2, 2, 10, -2, 2), start: new Vec3(500.5, 64, 0.5), fly: false });
    bot.game.dimension = 'overworld';
    const travellingSeen = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        travellingSeen.push(site.isTravellingToSite());
        if (text.startsWith('/ts')) {
            // 切過去被放回上次離開的位置：終界虛空底下
            setTimeout(() => { bot.game.dimension = 'the_end'; bot.entity.position = new Vec3(0.5, -70, 0.5); }, 20);
        }
        if (text.startsWith('/homes')) { bot.entity.position = new Vec3(0.5, 11, 0.5); bot.entity.onGround = true; }
    };
    const bp = { dimension: 'the_end', min: new Vec3(-5, 10, -5), max: new Vec3(5, 20, 5) };
    try {
        const since = Date.now();
        const result = await quiet(() => site.travelToSite(bot, bp, () => true));
        assert.deepStrictEqual(result, { ok: true, traveled: true });
        assert.deepStrictEqual(bot.chats, ['/ts 97', '/homes HIRO_NAGA']);
        assert.ok(Date.now() - since < 2000, `等了 ${Date.now() - since}ms，應該馬上送 /homes`);
        assert.deepStrictEqual(travellingSeen, [true, true]);
        assert.strictEqual(site.isTravellingToSite(), false);
    } finally {
        config.BUILD.SITE_COMMANDS = restore.cmds;
        bot.stop();
    }
});

test('fallingIntoVoid：站在地上、浮在虛空上、掉到世界底下', () => {
    const bot = voidBot({ solid: platform(-2, 2, 10, -2, 2), start: new Vec3(0.5, 11, 0.5) });
    try {
        bot.entity.onGround = true;
        assert.strictEqual(site.fallingIntoVoid(bot), false);
        bot.entity.onGround = false;
        bot.entity.position = new Vec3(10.5, 30, 0.5);
        assert.strictEqual(site.fallingIntoVoid(bot), true);
        bot.entity.position = new Vec3(0.5, -5, 0.5);
        assert.strictEqual(site.fallingIntoVoid(bot), true);
    } finally {
        bot.stop();
    }
});
