const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { resolveAttackTargets, findAttackTarget } = require('./attack');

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
