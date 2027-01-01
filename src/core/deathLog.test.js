const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { installDeathLog, describeDamageEvent, readDamageTypes } = require('./deathLog');

test('describeDamageEvent：傷害種類說成人話，投射物列出子彈和發射的怪', () => {
    const types = ['arrow', 'fall', 'mob_projectile'];
    const entities = { 5: { name: 'shulker' }, 9: { name: 'shulker_bullet' } };
    assert.strictEqual(describeDamageEvent({ sourceTypeId: 1, sourceCauseId: 0, sourceDirectId: 0 }, types, entities), '摔落');
    assert.strictEqual(describeDamageEvent({ sourceTypeId: 2, sourceCauseId: 6, sourceDirectId: 10 }, types, entities), '投射物（界伏蚌子彈、火球…）（shulker_bullet ← shulker）');
    assert.strictEqual(describeDamageEvent({ sourceTypeId: 7, sourceCauseId: 0, sourceDirectId: 0 }, null, entities), '傷害種類 #7');
});

test('readDamageTypes：讀 registry_data 的 damage_type 清單（NBT 或已簡化）', () => {
    const simple = { 'minecraft:damage_type': { type: 'minecraft:damage_type', value: [{ name: 'minecraft:fall', id: 1 }, { name: 'minecraft:arrow', id: 0 }] } };
    assert.deepStrictEqual(readDamageTypes(simple), ['arrow', 'fall']);
    assert.strictEqual(readDamageTypes(null), null);
});

test('死亡記錄：damage_event 記下傷害種類、掉血當下的位置和飄浮效果', async () => {
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.health = 20;
    bot.food = 20;
    bot.entity = { id: 3, position: new Vec3(1, 80, 2), onGround: false, effects: { 25: { id: 25, amplifier: 1 } } };
    bot.registry = { effects: { 25: { name: 'Levitation' } } };
    bot.game = { dimension: 'the_end' };
    bot.entities = { 3: bot.entity };
    bot.inventory = { items: () => [] };
    const written = [];
    const log = installDeathLog(bot, {}, { damageTypes: ['fall'], config: { writeDelayMs: 5 }, writeEventLog: (f, n, content) => { written.push(content); return 'x'; } });
    const realLog = console.log;
    console.log = () => { };
    try {
        bot._client.emit('damage_event', { entityId: 3, sourceTypeId: 0, sourceCauseId: 0, sourceDirectId: 0 });
        bot.health = 0;
        bot.emit('health');
        bot.emit('death');
        await new Promise((r) => setTimeout(r, 30));
    } finally {
        console.log = realLog;
        log.remove();
    }
    assert.match(written[0], /血量 20 → 0（-20），摔落，飽食度 20｜\(1\.0, 80\.0, 2\.0\)、在空中、效果 Levitation 2/);
});
