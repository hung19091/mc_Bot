const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const { resolveBreedingAnimals, findBreedingPair, isBaby, patrolStops } = require('./breeding');

const registry = require('prismarine-registry')('1.20.4');
const BABY_INDEX = registry.entitiesByName.cow.metadataKeys.indexOf('baby');

function createBot(entities, inventory) {
    const self = { id: 0, position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 };
    return {
        registry,
        entity: self,
        entities: Object.fromEntries([self, ...entities].map((entity) => [entity.id, entity])),
        inventory: { items: () => inventory.map((name) => ({ name, count: 64 })) }
    };
}

const animal = (id, name, x, baby = false) => {
    const metadata = [];
    metadata[BABY_INDEX] = baby;
    return { id, name, height: 1.4, position: new Vec3(x, 64, 0.5), metadata };
};

test('breed 只接受 true 或認得的動物名稱', () => {
    assert.ok(resolveBreedingAnimals(true).includes('cow'));
    assert.deepStrictEqual(resolveBreedingAnimals(['cow', 'pig']), ['cow', 'pig']);
    assert.strictEqual(resolveBreedingAnimals(['wolf']), null); // 要先馴服，不支援
    assert.strictEqual(resolveBreedingAnimals([]), null);
});

test('findBreedingPair：挑兩隻同種、成年、沒餵過、搆得到的動物', () => {
    const entities = [
        animal(1, 'cow', 2),
        animal(2, 'cow', 3),
        animal(3, 'cow', 1.5, true), // 幼年，不餵
        animal(4, 'cow', 20),        // 太遠
        animal(5, 'pig', 2)          // 只有一隻豬，湊不成對
    ];
    const bot = createBot(entities, ['wheat', 'carrot']);
    const names = resolveBreedingAnimals(true);

    assert.strictEqual(isBaby(bot, bot.entities[3]), true);
    const plan = findBreedingPair(bot, { names, radius: 4, fedAt: new Map() });
    assert.strictEqual(plan.food, 'wheat');
    assert.deepStrictEqual(plan.pair.map((entity) => entity.id).sort(), [1, 2]);

    // 其中一隻剛餵過：湊不成對
    assert.deepStrictEqual(findBreedingPair(bot, { names, radius: 4, fedAt: new Map([[1, Date.now()]]) }), {});
});

test('findBreedingPair：有動物但身上沒有牠們的食物時說缺什麼', () => {
    const bot = createBot([animal(1, 'pig', 2), animal(2, 'pig', 3)], ['wheat']);
    const plan = findBreedingPair(bot, { names: ['pig'], radius: 4, fedAt: new Map() });
    assert.strictEqual(plan.reason, 'no-food');
    assert.ok(plan.detail.includes('carrot'));
});

test('patrolStops：路線每 3 格切一站，含頭尾', () => {
    assert.deepStrictEqual(patrolStops([[0, 64, 0], [0, 64, 15]]),
        [[0, 64, 0], [0, 64, 3], [0, 64, 6], [0, 64, 9], [0, 64, 12], [0, 64, 15]]);
    assert.deepStrictEqual(patrolStops([[0, 64, 0], [1, 64, 0]]), [[0, 64, 0], [1, 64, 0]]);
});

test('feed：先送點在身上再送互動，動物冒愛心才算餵成功；沒冒愛心就丟出原因', async () => {
    const { EventEmitter } = require('node:events');
    const { Vec3 } = require('vec3');
    const { feed, BREEDING_CONFIG } = require('./breeding');
    const saved = BREEDING_CONFIG.heartsWaitMs;
    BREEDING_CONFIG.heartsWaitMs = 20;
    try {
        const wheat = { name: 'wheat', type: 1, count: 10, slot: 36 };
        const sent = [];
        let hearts = true;
        const bot = Object.assign(new EventEmitter(), {
            _client: new EventEmitter(),
            entity: { position: new Vec3(0, 64, 0) },
            heldItem: wheat,
            inventory: { items: () => [wheat] },
            lookAt: async () => {},
            activateEntityAt: async () => { sent.push('interact_at'); },
            activateEntity: async (animal) => {
                sent.push('interact');
                if (hearts) setImmediate(() => bot._client.emit('entity_status', { entityId: animal.id, entityStatus: 18 }));
                else bot.emit('messagestr', '你沒有權限在這個領地互動', 'game_info');
            }
        });
        const sheep = { id: 7, name: 'sheep', height: 1.3, position: new Vec3(2, 64, 0) };
        await feed(bot, sheep, 'wheat');
        assert.deepStrictEqual(sent, ['interact_at', 'interact']);
        hearts = false;
        await assert.rejects(feed(bot, sheep, 'wheat'), /餵了沒冒愛心（wheat 10 → 10、手上 wheat.*伺服器說：（動作列）你沒有權限在這個領地互動/);
    } finally {
        BREEDING_CONFIG.heartsWaitMs = saved;
    }
});
