const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { resolveAttackTargets, findAttackTarget, isJunkMob, describeNearby } = require('./attack');

const registry = require('prismarine-registry')('1.20.4');

test('attack 只接受存在的怪物名稱陣列', () => {
    assert.deepStrictEqual(resolveAttackTargets(registry, ['pillager', 'vindicator']), ['pillager', 'vindicator']);
    assert.strictEqual(resolveAttackTargets(registry, ['pilager']), null);
    assert.strictEqual(resolveAttackTargets(registry, []), null);
    assert.strictEqual(resolveAttackTargets(registry, true), null);
});

test('findAttackTarget：只打指定的怪物，挑攻擊距離內最近的', () => {
    const self = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 };
    const mob = (name, x, height = 1.95) => ({ name, height, position: new Vec3(x, 64, 0.5) });
    const bot = {
        entity: self,
        entities: {
            1: self,
            2: mob('pillager', 3.0),            // 2.5 格，打得到
            3: mob('pillager', 2.0),            // 1.5 格，最近
            4: mob('zombified_piglin', 1.0),    // 更近但不在名單
            5: mob('pillager', 6.0),            // 太遠
            6: { name: 'HIRO_QQX', type: 'player', height: 1.8, position: new Vec3(1, 64, 0.5) }
        }
    };
    const names = new Set(['pillager']);
    assert.strictEqual(findAttackTarget(bot, names, 3), bot.entities[3]);
    delete bot.entities[3];
    assert.strictEqual(findAttackTarget(bot, names, 3), bot.entities[2]);
    delete bot.entities[2];
    assert.strictEqual(findAttackTarget(bot, names, 3), null);
});

test('isJunkMob：其他敵對生物算雜怪；目標本身、會整群反擊或打不贏的不算；動物和玩家不算', () => {
    const names = new Set(['drowned']);
    const mob = (name) => ({ name, type: registry.entitiesByName[name].type });
    for (const name of ['zombie', 'husk', 'skeleton', 'creeper', 'spider', 'slime', 'phantom', 'breeze']) {
        assert.strictEqual(isJunkMob(mob(name), names), true, name);
    }
    for (const name of ['drowned', 'zombified_piglin', 'enderman', 'piglin', 'warden', 'iron_golem', 'cow', 'villager']) {
        assert.strictEqual(isJunkMob(mob(name), names), false, name);
    }
    assert.strictEqual(isJunkMob({ name: 'HIRO_QQX', type: 'player' }, names), false);
});

test('findAttackTarget 給 match 就改挑雜怪；describeNearby 標出目標和打得到的數量', () => {
    const self = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 };
    const mob = (name, x) => ({ name, type: registry.entitiesByName[name].type, height: 1.95, position: new Vec3(x, 64, 0.5) });
    const bot = { entity: self, entities: { 1: self, 2: mob('zombie', 2.0), 3: mob('zombified_piglin', 1.0), 4: mob('zombie', 6.0), 5: mob('drowned', 7.0) } };
    const names = new Set(['drowned']);
    assert.strictEqual(findAttackTarget(bot, names, 3), null);
    assert.strictEqual(findAttackTarget(bot, names, 3, (entity) => isJunkMob(entity, names)), bot.entities[2]);
    assert.strictEqual(describeNearby(bot, names, 3), 'zombie×2（打得到 1）、zombified_piglin×1（打得到 1）、🎯drowned×1');
});

test('eyeDistance：量到碰撞箱最近的一點（原版量法），比量到身體中心多打得到約半個身寬', () => {
    const { eyeDistance, ATTACK_CONFIG } = require('./attack');
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 } };
    const husk = (x, y = 64) => ({ name: 'husk', width: 0.6, height: 1.95, position: new Vec3(x, y, 0.5) });
    // 同一層：眼睛高度在屍殼身體範圍內，只差水平距離扣掉半個身寬
    assert.ok(Math.abs(eyeDistance(bot, husk(3.65)) - 2.85) < 1e-9);
    assert.ok(eyeDistance(bot, husk(3.65)) <= ATTACK_CONFIG.reach);  // 中心 3.15 格，以前量中心打不到
    assert.ok(eyeDistance(bot, husk(3.75)) > ATTACK_CONFIG.reach);   // 邊緣 2.95 格：超過原版 3 格前的安全邊
    // 低一層：要算上高度差（眼睛 65.62，屍殼頭頂 64.95）
    assert.ok(Math.abs(eyeDistance(bot, husk(0.5, 63)) - (65.62 - 64.95)) < 1e-9);
});

const { EventEmitter } = require('events');
const { startAttackLoop, stopAttackLoop, ATTACK_CONFIG } = require('./attack');

/** 假 BOT：屍殼在 2 格、掠奪者擠在 1.5 格；hurtOnHit 決定打屍殼有沒有受傷。 */
function crowdBot({ hurtOnHit }) {
    const bot = new EventEmitter();
    const self = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, height: 1.8 };
    const mob = (id, name, x) => ({ id, name, type: registry.entitiesByName[name].type, height: 1.95, position: new Vec3(x, 64, 0.5) });
    Object.assign(bot, {
        entity: self,
        registry,
        entities: { 1: self, 2: mob(2, 'husk', 2.5), 3: mob(3, 'pillager', 2.0) },
        heldItem: { name: 'diamond_sword' },
        inventory: { items: () => [] },
        attacked: [],
        lookAt: async () => {},
        attack(entity) {
            bot.attacked.push(entity.name);
            if (entity.name === 'husk' && hurtOnHit) setImmediate(() => bot.emit('entityHurt', entity));
        }
    });
    return bot;
}

async function runAttack(bot, ms) {
    const saved = { ...ATTACK_CONFIG };
    Object.assign(ATTACK_CONFIG, { cooldownMs: 1, waitMs: 1, noEffectHits: 3, ignoreMs: 60000 });
    try {
        startAttackLoop(bot, { mobs: ['husk'], radius: 3 });
        await new Promise((resolve) => setTimeout(resolve, ms));
    } finally {
        stopAttackLoop();
        Object.assign(ATTACK_CONFIG, saved);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

test('定點擊殺：目標打了好幾下都沒受傷（被擠在前面的雜怪擋住）→ 略過牠，馬上清前面的雜怪', async () => {
    const bot = crowdBot({ hurtOnHit: false });
    await runAttack(bot, 150);
    const firstJunk = bot.attacked.indexOf('pillager');
    assert.ok(firstJunk >= 0, bot.attacked.join(','));
    assert.ok(bot.attacked.slice(0, firstJunk).every((name) => name === 'husk'));
    assert.strictEqual(firstJunk, 3); // 屍殼打 3 下沒反應才換
});

test('定點擊殺：目標打得到（有受傷）就一直打目標，不去打雜怪', async () => {
    const bot = crowdBot({ hurtOnHit: true });
    await runAttack(bot, 150);
    assert.ok(bot.attacked.length > 5);
    assert.ok(bot.attacked.every((name) => name === 'husk'), bot.attacked.join(','));
});

test('blockedByBlock：刷怪塔從縫隙只看得到怪物的腳也算打得到；整隻都被擋住才算隔牆', () => {
    const { blockedByBlock } = require('./attack');
    const husk = { name: 'husk', height: 1.95, width: 0.6, position: new Vec3(0.5, 66, 3.5) }; // 斜上方
    const self = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 };
    // 假世界：牆在 z=2；visible 決定哪些點從縫隙看得到（看不到的在牆上撞到方塊）
    const world = (visible) => ({
        raycast(from, dir, distance) {
            const end = from.plus(dir.scaled(distance));
            if (visible(end)) return null;
            const t = (2 - from.z) / dir.z;
            return { position: new Vec3(0, Math.floor(from.y + dir.y * t), 2), intersect: from.plus(dir.scaled(t)) };
        }
    });
    const feetOnly = { entity: self, world: world((p) => p.y < 66 + 1.95 * 0.2) };
    assert.strictEqual(blockedByBlock(feetOnly, husk), false);
    const walled = { entity: self, world: world(() => false) };
    assert.strictEqual(blockedByBlock(walled, husk), true);
    assert.strictEqual(blockedByBlock({ entity: self }, husk), false); // 沒有 raycast 當沒擋
});
