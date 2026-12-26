const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');

const { loadWholeSite } = require('./loadSite');

// 只有離 BOT 水平 32 格內的格子算載入（模擬伺服器視距）；飛走的地方就卸載
function createSite(cells) {
    const world = new Map(cells.map(([pos, name]) => [pos.toString(), name]));
    const bot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt(pos) {
            const p = this.entity.position;
            if (Math.hypot(pos.x - p.x, pos.z - p.z) > 32) return null;
            return { name: world.get(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)).toString()) || 'air', position: pos };
        }
    };
    const blocks = new Map(cells.map(([pos, name]) => [pos.toString(), { pos, name }]));
    const bp = { blocks, max: { y: Math.max(...cells.map(([pos]) => pos.y)) } };
    return { bot, bp };
}

test('loadWholeSite：沒載入的格子飛過去載入，飛走後卸載的格子用快照，比對時全部看得到；最後落地', async () => {
    const near = new Vec3(1, 64, 1);
    const far = new Vec3(200, 64, 0);
    const { bot, bp } = createSite([[near, 'stone'], [far, 'note_block']]);
    assert.strictEqual(bot.blockAt(far), null);
    const routes = [];
    let landed = false;
    const deps = {
        canFly: () => true,
        beginHover: () => true,
        endHover: async () => { landed = true; },
        sleep: async () => {},
        flyRoute: async (b, route, isActive) => {
            routes.push(route.map((p) => p.floored().toString()));
            b.entity.position = route[route.length - 1].clone();
            return { ok: true };
        }
    };
    const said = [];
    const result = await loadWholeSite(bot, bp, () => true, { say: (t) => said.push(t), deps });
    assert.strictEqual(result.unloaded, 0);
    assert.strictEqual(result.flown, 1);
    assert.deepStrictEqual(routes[0], [new Vec3(0, 68, 0).toString(), new Vec3(200, 68, 0).toString()]); // 藍圖最高點上方 4 格
    assert.strictEqual(bot.blockAt(near), null); // 飛走後近的卸載了
    assert.strictEqual(result.view.blockAt(near).name, 'stone'); // 快照還在
    assert.strictEqual(result.view.blockAt(far).name, 'note_block');
    assert.ok(landed);
    assert.match(said[0], /1 格沒載入，飛過去載入/);
});

test('loadWholeSite：全部載入了不飛；不准飛就說明，照樣回傳看得到的', async () => {
    const { bot, bp } = createSite([[new Vec3(1, 64, 1), 'stone']]);
    const flew = [];
    const deps = { canFly: () => true, beginHover: () => true, endHover: async () => {}, sleep: async () => {}, flyRoute: async () => { flew.push(1); return { ok: true }; } };
    const all = await loadWholeSite(bot, bp, () => true, { deps });
    assert.strictEqual(all.flown, 0);
    assert.strictEqual(flew.length, 0);

    const far = createSite([[new Vec3(1, 64, 1), 'stone'], [new Vec3(300, 64, 0), 'glass']]);
    const grounded = await loadWholeSite(far.bot, far.bp, () => true, { deps: { ...deps, canFly: () => false } });
    assert.strictEqual(grounded.unloaded, 1);
    assert.match(grounded.reason, /不准飛/);
    assert.strictEqual(grounded.view.blockAt(new Vec3(1, 64, 1)).name, 'stone');
});

test('loadWholeSite：飛了還是載入不了（區塊沒送來）連續兩趟就放棄，不會一直飛', async () => {
    const { bot, bp } = createSite([[new Vec3(1, 64, 1), 'stone'], [new Vec3(500, 64, 0), 'glass']]);
    let flights = 0;
    const deps = {
        canFly: () => true, beginHover: () => true, endHover: async () => {}, sleep: async () => {},
        flyRoute: async () => { flights += 1; return { ok: false, retry: true, reason: '會撞到方塊' }; } // 原地沒動
    };
    const result = await loadWholeSite(bot, bp, () => true, { deps });
    assert.strictEqual(flights, 2);
    assert.strictEqual(result.unloaded, 1);
    assert.match(result.reason, /載入不了.*會撞到方塊/);
});
