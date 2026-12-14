const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const signChest = require('../mining/signChest');
const { takeFromChest, returnToChests } = require('./borrow');

Object.assign(signChest.CHEST_RETRY_CONFIG, { settleMs: 0, verifyTimeoutMs: 50 });

const CHEST_POS = new Vec3(3, 64, 0);
const SIGN_POS = new Vec3(3, 65, 0); // 箱子上面的告示牌

function createBot({ inventory = [], chestItems = [], signText = ['HIRO_NAGA', '釣竿飼料區'] } = {}) {
    const bot = {
        registry: { blocksArray: [{ name: 'oak_sign', id: 5 }] },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => inventory },
        pathfinder: { movements: null, setGoal() { }, goto: () => Promise.resolve() },
        findBlocks: () => [SIGN_POS],
        blockAt(pos) {
            if (pos.equals(CHEST_POS)) return { name: 'chest', position: CHEST_POS };
            if (pos.equals(SIGN_POS)) return { name: 'oak_sign', position: SIGN_POS, getSignText: () => signText };
            return { name: 'air', position: pos };
        },
        clearControlStates() { },
        async openChest() {
            return {
                containerItems: () => chestItems,
                async withdraw(type, metadata, count) {
                    const index = chestItems.findIndex((item) => item.type === type);
                    const item = chestItems.splice(index, 1)[0];
                    inventory.push({ ...item, count });
                },
                async deposit(type) {
                    const index = inventory.findIndex((item) => item.type === type);
                    chestItems.push(inventory.splice(index, 1)[0]);
                },
                close() { }
            };
        }
    };
    return { bot, inventory, chestItems };
}

test('take：從「HIRO_NAGA 釣竿飼料區」告示牌旁的箱子拿指定物品，記下箱子位置；任務結束後放回去', async () => {
    const { bot, inventory, chestItems } = createBot({
        inventory: [{ name: 'cooked_beef', type: 9, count: 20 }],
        chestItems: [{ name: 'fishing_rod', type: 5, count: 1 }, { name: 'dirt', type: 6, count: 64 }]
    });

    const record = await takeFromChest(bot, { names: ['fishing_rod'] }, () => true);
    assert.deepStrictEqual(record, { chest: [3, 64, 0], names: ['fishing_rod'] });
    assert.ok(inventory.some((item) => item.name === 'fishing_rod'));
    assert.ok(chestItems.some((item) => item.name === 'dirt')); // 沒寫的不拿

    assert.deepStrictEqual(await returnToChests(bot, [record], () => true), []);
    assert.ok(!inventory.some((item) => item.name === 'fishing_rod'));
    assert.ok(inventory.some((item) => item.name === 'cooked_beef')); // 不是借來的不放
});

test('take：箱子裡沒有、告示牌對不上、座標不是箱子，都丟出錯誤', async () => {
    const { bot } = createBot({ chestItems: [{ name: 'dirt', type: 6, count: 64 }] });
    await assert.rejects(takeFromChest(bot, { names: ['wheat'] }, () => true), /箱子裡沒有 wheat/);
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], sign: '飼料區B' }, () => true), /找不到「HIRO_NAGA 飼料區B」告示牌/);
    await assert.rejects(takeFromChest(bot, { names: ['wheat'], chest: [9, 9, 9] }, () => true), /不是箱子/);
    // 指定座標就不看告示牌
    const other = createBot({ chestItems: [{ name: 'wheat', type: 7, count: 64 }], signText: ['別人', '釣竿飼料區'] });
    assert.ok(await takeFromChest(other.bot, { names: ['wheat'], chest: [3, 64, 0] }, () => true));
});

test('歸還：借的東西用完了就不用開箱；離箱子太遠就回報', async () => {
    const { bot } = createBot();
    let opened = false;
    bot.openChest = async () => { opened = true; };
    assert.deepStrictEqual(await returnToChests(bot, [{ chest: [3, 64, 0], names: ['fishing_rod'] }], () => true), []);
    assert.strictEqual(opened, false);

    bot.inventory.items = () => [{ name: 'wheat', type: 7, count: 10 }];
    bot.entity.position = new Vec3(500, 64, 0);
    const problems = await returnToChests(bot, [{ chest: [3, 64, 0], names: ['wheat'] }], () => true);
    assert.match(problems[0], /離箱子太遠/);
});
