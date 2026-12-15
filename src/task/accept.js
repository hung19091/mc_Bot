// 接任務：切到空手（或普通方塊）→ 蹲下左鍵點腳下地板 → 確認側邊欄出現任務。
// 快捷欄塞滿拿不出空手時，先把快捷欄的一樣東西挪進背包；背包也滿了才回基地存倉，存完再挪一次。
const { waitForCondition } = require('../core/utils');
const { describeTask } = require('./taskInfo');
const { TASK_CONFIG, pause, readTask } = require('./shared');

// 接任務時手上拿的東西：優先空手，沒有空格才拿這些沒有右鍵功能的普通方塊
const PLAIN_BLOCKS = new Set([
    'dirt', 'coarse_dirt', 'grass_block', 'cobblestone', 'stone', 'cobbled_deepslate', 'deepslate',
    'netherrack', 'andesite', 'diorite', 'granite', 'tuff', 'sand', 'gravel', 'sandstone'
]);

/**
 * 切到空手；快捷欄沒空格時改拿普通方塊。
 * @returns {boolean}
 */
function holdEmptyHand(bot) {
    const start = bot.inventory.hotbarStart;
    for (let i = 0; i < 9; i++) {
        if (!bot.inventory.slots[start + i]) {
            bot.setQuickBarSlot(i);
            return true;
        }
    }
    for (let i = 0; i < 9; i++) {
        const item = bot.inventory.slots[start + i];
        if (item && PLAIN_BLOCKS.has(item.name)) {
            bot.setQuickBarSlot(i);
            return true;
        }
    }
    return false;
}

// 挪去背包時的優先順序：越前面越先挪。工具留在快捷欄，之後挖土、打怪不用再換
const isTool = (name) => /_(sword|axe|pickaxe|shovel|hoe)$/.test(name) || name === 'fishing_rod';

/**
 * 把快捷欄的一樣東西挪到背包（主背包 27 格）的空位，騰出空手。優先挪非工具（例如食物），都是工具才挪工具。
 * @returns {Promise<boolean>} 是否騰出空格
 */
async function moveHotbarItemToBackpack(bot) {
    const { slots, hotbarStart } = bot.inventory;
    let emptySlot = -1;
    for (let slot = 9; slot < hotbarStart; slot++) {
        if (!slots[slot]) {
            emptySlot = slot;
            break;
        }
    }
    if (emptySlot < 0) return false;

    const hotbar = [];
    for (let i = 0; i < 9; i++) {
        if (slots[hotbarStart + i]) hotbar.push(hotbarStart + i);
    }
    const source = hotbar.find((slot) => !isTool(slots[slot].name)) ?? hotbar[0];
    if (source === undefined) return true; // 其實有空格

    const name = slots[source].name;
    try {
        await bot.moveSlotItem(source, emptySlot);
    } catch (err) {
        console.log(`⚠️ [任務] 把 ${name} 挪去背包失敗：${err.message}`);
        return false;
    }
    console.log(`🎒 [任務] 快捷欄滿了，把 ${name} 挪去背包，空出手接任務`);
    return !slots[source];
}

/**
 * 騰出空手：快捷欄有空格或普通方塊就直接拿；沒有就挪一樣東西去背包；背包也滿就存倉後再挪一次。
 * @returns {Promise<boolean>}
 */
async function freeHand(bot, isActive, storeItems) {
    if (holdEmptyHand(bot)) return true;
    if (await moveHotbarItemToBackpack(bot) && holdEmptyHand(bot)) return true;
    if (!storeItems || !isActive()) return false;

    console.log('🎒 [任務] 快捷欄和背包都滿了，先回基地存倉');
    await storeItems();
    if (!isActive()) return false;
    if (holdEmptyHand(bot)) return true;
    return await moveHotbarItemToBackpack(bot) && holdEmptyHand(bot);
}

/**
 * 蹲下並左鍵點腳下地板。左鍵 = 送出「開始挖掘」後立刻「取消挖掘」，不會真的把地板挖掉。
 * @returns {Promise<boolean>} 是否有點下去（不代表伺服器有接受）
 */
async function clickFloor(bot, notices) {
    if (!holdEmptyHand(bot)) {
        notices.once('accept:no-hand', '要接任務，但存倉後快捷欄和背包還是滿的（都是存倉會保留的工具、食物），騰不出空手。');
        return false;
    }

    const floor = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
    // hardness 0 的方塊（花草之類）一按就壞，不能拿來點
    if (!floor || floor.boundingBox !== 'block' || !(floor.hardness > 0)) {
        notices.once('accept:no-floor', `要接任務，但腳下不是可以點的地板（${floor ? floor.name : '沒有方塊'}）。`);
        return false;
    }

    bot.setControlState('sneak', true);
    try {
        await bot.waitForTicks(2);
        await bot.lookAt(floor.position.offset(0.5, 1, 0.5), true);
        bot._client.write('block_dig', { status: 0, location: floor.position, face: 1 });
        bot.swingArm();
        bot._client.write('block_dig', { status: 1, location: floor.position, face: 1 });
        await bot.waitForTicks(5);
    } finally {
        bot.setControlState('sneak', false);
    }
    console.log(`👆 [任務] 已蹲下左鍵點擊地板（${floor.name}）`);
    return true;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {() => boolean} isActive
 * @param {object} notices
 * @param {{storeItems?: () => Promise<void>}} [options] storeItems：快捷欄沒空格時呼叫，回基地存倉
 */
async function acceptTask(bot, isActive, notices, { storeItems } = {}) {
    console.log('✨ [任務] 目前沒有任務，嘗試接取...');
    await freeHand(bot, isActive, storeItems);
    if (!isActive()) return;
    for (let attempt = 1; attempt <= TASK_CONFIG.acceptAttempts && isActive(); attempt++) {
        if (!(await clickFloor(bot, notices))) break;

        const accepted = await waitForCondition(
            () => {
                const info = readTask(bot);
                return Boolean(info) && info.status !== 'available';
            },
            TASK_CONFIG.acceptVerifyMs,
            () => !isActive(),
            500
        );
        if (accepted) {
            notices.clear('accept:failed', 'accept:no-hand', 'accept:no-floor');
            const info = readTask(bot);
            console.log(`✅ [任務] 接到任務：${info ? describeTask(info) : '（讀不到）'}`);
            return;
        }
        console.log(`⚠️ [任務] 第 ${attempt} 次點擊後側邊欄沒有變化`);
    }

    if (!isActive()) return;
    notices.once('accept:failed', '接不到任務，之後每分鐘再試一次。');
    await pause(TASK_CONFIG.acceptRetryCooldownMs, isActive);
}

module.exports = { acceptTask };
