// 接任務：切到空手（或普通方塊）→ 蹲下左鍵點腳下地板 → 確認側邊欄出現任務。
// 快捷欄塞滿拿不出空手時，先把快捷欄的一樣東西挪進背包；背包也滿了才回基地存倉，存完再挪一次。
const config = require('../../config');
const { waitForCondition } = require('../core/utils');
const { describeTask } = require('./taskInfo');
const { TASK_CONFIG, pause, readTask, positionText } = require('./shared');
const { Vec3 } = require('vec3');
const { warpHome } = require('./home');
const { walkStraightTo } = require('./movement');
const { isSafeToClick, describeBlock } = require('../core/floorClick');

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

// hardness 0 的方塊（花草之類）一按就壞，不能拿來點
const isClickable = (block) => Boolean(block) && block.boundingBox === 'block' && block.hardness > 0;

/**
 * 找腳下可以點的地板。先看腳正下方，再看身體四個角下面（玩家寬 0.6 格，站在格子邊緣時
 * 腳的整數座標下面可能是空氣，人其實踩在隔壁那格上）。用「腳底再往下一點點」那格，
 * 站在半磚、地毯上也找得到。
 * @returns {import('prismarine-block').Block | null}
 */
function findFloor(bot) {
    const { x, y, z } = bot.entity.position;
    const below = Math.floor(y - 0.01);
    const points = [[x, z], [x - 0.29, z - 0.29], [x + 0.29, z - 0.29], [x - 0.29, z + 0.29], [x + 0.29, z + 0.29]];
    for (const [px, pz] of points) {
        const block = bot.blockAt(new Vec3(Math.floor(px), below, Math.floor(pz)));
        if (isClickable(block)) return block;
    }
    return null;
}

/** 腳下沒地板時記下現場：位置、有沒有站在地上、腳下那格是什麼。 */
function floorReport(bot) {
    const { x, y, z } = bot.entity.position;
    const under = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y - 0.01), Math.floor(z)));
    return `位置 ${positionText(bot)}，${bot.entity.onGround ? '站在地上' : '沒站在地上（懸空、在水裡或還在掉）'}，`
        + `腳下 ${under ? under.name : '區塊還沒載入'}`;
}

/**
 * 腳下沒有可以點的地板（例如回家的傳送沒成功，停在奇怪的位置）：先等一下看會不會落地，
 * 還是沒有就重送回家指令，傳送完再找一次。原地每分鐘重試不會變好，所以一定要換個位置。
 * @returns {Promise<boolean>} 是否找到地板
 */
async function recoverFloor(bot, isActive) {
    console.log(`⚠️ [任務] 要接任務，但腳下沒有可以點的地板：${floorReport(bot)}`);
    if (!bot.entity.onGround) {
        await waitForCondition(() => bot.entity.onGround, 3000, () => !isActive(), 100);
        if (!isActive()) return false;
        if (findFloor(bot)) return true;
    }
    if (!config.TASK_HOME_COMMAND) return false;
    await warpHome(bot, isActive, { label: '換個位置再接任務' });
    if (!isActive()) return false;
    if (findFloor(bot)) {
        console.log(`✅ [任務] 傳送後腳下有地板了（${positionText(bot)}）`);
        return true;
    }
    return false;
}

/**
 * 蹲下並左鍵點腳下地板。左鍵 = 送出「開始挖掘」後立刻「取消挖掘」，不會真的把地板挖掉。
 * @returns {Promise<boolean>} 是否有點下去（不代表伺服器有接受）
 */
async function clickFloor(bot, notices, isActive) {
    if (!holdEmptyHand(bot)) {
        notices.once('accept:no-hand', '要接任務，但存倉後快捷欄和背包還是滿的（都是存倉會保留的工具、食物），騰不出空手。');
        return false;
    }

    let floor = findFloor(bot);
    if (!floor && await recoverFloor(bot, isActive)) floor = findFloor(bot);
    if (!floor) {
        if (isActive()) notices.once('accept:no-floor', `要接任務，但腳下不是可以點的地板，重送回家指令也沒用。${floorReport(bot)}`);
        return false;
    }
    if (!isSafeToClick(floor)) {
        // 軟的地板（例如地下倉儲區的黑色羊毛）左鍵實際被挖掉過：不在這裡點，回家再點
        console.log(`⚠️ [任務] 腳下是 ${describeBlock(floor)}，太軟，左鍵可能把它挖掉（${positionText(bot)}），先回家再接任務`);
        if (config.TASK_HOME_COMMAND) await warpHome(bot, isActive, { label: '換到硬地板再接任務' });
        if (!isActive()) return false;
        floor = findFloor(bot);
        if (!floor || !isSafeToClick(floor)) {
            notices.once('accept:soft-floor', `要接任務，但腳下是 ${describeBlock(floor)}，太軟不敢點（點了可能被挖掉），回家也沒換到硬地板。${floorReport(bot)}`);
            return false;
        }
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

/** 完整一格的方塊（不是樓梯、半磚、地毯之類）。測試的假方塊沒有 shapes，當作完整的。 */
function isFullCube(block) {
    if (!block || !Array.isArray(block.shapes)) return Boolean(block);
    return block.shapes.length === 1 && block.shapes[0].join(',') === '0,0,0,1,1,1';
}

const isOpen = (block) => Boolean(block) && block.boundingBox === 'empty' && !/water|lava/.test(block.name);

/**
 * 旁邊 acceptMoveRange 格內可以站、腳下是完整一格可以點的地板（近的先），不含現在站的那格。
 * @returns {Vec3[]} 腳要站的位置
 */
function plainFloorSpots(bot) {
    const { x, y, z } = bot.entity.position;
    const floorY = Math.floor(y - 0.01);
    const here = new Vec3(Math.floor(x), floorY, Math.floor(z));
    const spots = [];
    const range = TASK_CONFIG.acceptMoveRange;
    for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -range; dx <= range; dx++) {
            for (let dz = -range; dz <= range; dz++) {
                const floor = here.offset(dx, dy, dz);
                if (floor.equals(here)) continue;
                const block = bot.blockAt(floor);
                if (!isClickable(block) || !isFullCube(block)) continue;
                if (!isOpen(bot.blockAt(floor.offset(0, 1, 0))) || !isOpen(bot.blockAt(floor.offset(0, 2, 0)))) continue;
                spots.push(floor.offset(0, 1, 0));
            }
        }
    }
    const center = bot.entity.position;
    return spots.sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(center) - b.offset(0.5, 0, 0.5).distanceTo(center));
}

/** 走到旁邊一塊普通地板上。走到了回傳 true。 */
async function moveToPlainFloor(bot, isActive, why) {
    for (const spot of plainFloorSpots(bot).slice(0, 3)) {
        if (!isActive()) return false;
        console.log(`🚶 [任務] ${why}，走到旁邊的地板 (${spot.x}, ${spot.y}, ${spot.z}) 再點`);
        if (await walkStraightTo(bot, spot.x, spot.y, spot.z, isActive, { quiet: true })) return true;
    }
    return false;
}

/**
 * 點地板接任務，最多 acceptAttempts 次。
 * @returns {Promise<'accepted'|'failed'|'noclick'>} noclick：騰不出空手、找不到地板，換位置也沒用
 */
async function tryAccept(bot, isActive, notices) {
    for (let attempt = 1; attempt <= TASK_CONFIG.acceptAttempts && isActive(); attempt++) {
        if (!(await clickFloor(bot, notices, isActive))) return 'noclick';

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
            return 'accepted';
        }
        console.log(`⚠️ [任務] 第 ${attempt} 次點擊後側邊欄沒有變化`);
    }
    return 'failed';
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

    // 腳下是樓梯、半磚之類，代表不在平常接任務的地方（例如剛登入停在上次的位置、回家傳送沒成功）：直接回基地
    const floor = findFloor(bot);
    let warped = false;
    if (TASK_CONFIG.acceptRelocate && floor && !isFullCube(floor) && config.TASK_HOME_COMMAND) {
        console.log(`🏠 [任務] 腳下是 ${floor.name}，不像在基地，先回基地再接`);
        await warpHome(bot, isActive, { label: '回基地接任務', timing: TASK_CONFIG.acceptHomeTiming });
        warped = true;
    }
    if (!isActive()) return;

    let result = await tryAccept(bot, isActive, notices);
    // 點了沒反應：原地每分鐘重試不會變好，先回基地（剛回過就不用），再不行換到旁邊的普通地板
    if (result === 'failed' && TASK_CONFIG.acceptRelocate && isActive()) {
        if (!warped && config.TASK_HOME_COMMAND) {
            await warpHome(bot, isActive, { label: '接不到任務，回基地再試', timing: TASK_CONFIG.acceptHomeTiming });
            if (isActive()) result = await tryAccept(bot, isActive, notices);
        }
        if (result === 'failed' && isActive() && await moveToPlainFloor(bot, isActive, '點了接不到')) result = await tryAccept(bot, isActive, notices);
    }
    if (result === 'accepted' || !isActive()) return;
    notices.once('accept:failed', `接不到任務（回基地、換位置都點過了，現在在 ${positionText(bot)}），之後每分鐘再試一次。`);
    await pause(TASK_CONFIG.acceptRetryCooldownMs, isActive);
}

module.exports = { acceptTask, findFloor, plainFloorSpots, isFullCube };
