// 接任務：切到空手（或普通方塊）→ 蹲下左鍵點腳下地板 → 確認側邊欄出現任務。
// 快捷欄塞滿拿不出空手時，先回基地存倉把東西清掉再接。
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

/**
 * 蹲下並左鍵點腳下地板。左鍵 = 送出「開始挖掘」後立刻「取消挖掘」，不會真的把地板挖掉。
 * @returns {Promise<boolean>} 是否有點下去（不代表伺服器有接受）
 */
async function clickFloor(bot, notices) {
    if (!holdEmptyHand(bot)) {
        notices.once('accept:no-hand', '要接任務，但存倉後快捷欄還是沒有空格，也沒有泥土、圓石這類普通方塊可以拿，請幫 BOT 清一下快捷欄。');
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
    if (!holdEmptyHand(bot) && storeItems) {
        console.log('🎒 [任務] 快捷欄沒有空格可以空手接任務，先回基地存倉');
        await storeItems();
        if (!isActive()) return;
    }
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
