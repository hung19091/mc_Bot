// 隨身工作台：廢土手上拿著工作台、蹲下（Shift）再按左鍵，就會打開工作台視窗，不用放出來。
// 左鍵對著空氣才算（對著方塊會變成開始挖那格），所以先找一個 5 格內看不到方塊的方向再揮手。
const { sleep } = require('../core/utils');
const { equipToHand } = require('./equipItem');

const PORTABLE_TABLE_CONFIG = {
    item: 'crafting_table',
    openTimeoutMs: 3000,   // 揮手後等視窗打開
    sneakWaitMs: 150,      // 蹲下後等伺服器知道再揮手
    lookRange: 5,          // 這個距離內看得到方塊，就換個方向
    settleMs: 500          // 視窗打開後再等一下：伺服器有時連開兩次，第二個才是現在開著的
};

/** 要試的方向（mineflayer 的 pitch 正值是往上看）：正上方、水平四個方向、斜上方。 */
function candidateAngles(yaw) {
    const angles = [[yaw, Math.PI / 2]];
    for (let i = 0; i < 4; i++) angles.push([yaw + (i * Math.PI) / 2, 0], [yaw + (i * Math.PI) / 2, Math.PI / 4]);
    return angles;
}

/** 找一個看出去 lookRange 格內都沒有方塊的方向；都有方塊就回傳正上方（照樣試一次）。 */
async function lookAtAir(bot) {
    const angles = candidateAngles(bot.entity.yaw);
    for (const [yaw, pitch] of angles) {
        await bot.look(yaw, pitch, true);
        if (!bot.blockAtCursor(PORTABLE_TABLE_CONFIG.lookRange)) return true;
    }
    await bot.look(angles[0][0], angles[0][1], true);
    return false;
}

const isCraftingWindow = (window) => Boolean(window) && /crafting/.test(String(window.type)) && window.inventoryStart === 10;

/**
 * 拿著工作台 Shift + 左鍵打開工作台視窗。
 * @returns {Promise<object|null>} 打開的視窗；身上沒有工作台或沒打開回傳 null
 */
async function openPortableTable(bot) {
    if (isCraftingWindow(bot.currentWindow)) return bot.currentWindow;
    const table = bot.inventory.items().find((item) => item.name === PORTABLE_TABLE_CONFIG.item);
    if (!table) return null;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);

    const { yaw, pitch } = bot.entity;
    if (!(await equipToHand(bot, table))) {
        console.log(`⚠️ [隨身工作台] 沒辦法把工作台拿到手上（手上是 ${bot.heldItem ? bot.heldItem.name : '空手'}）`);
        return null;
    }
    await lookAtAir(bot);
    const opened = new Promise((resolve) => {
        const onOpen = (window) => resolve(window);
        bot.once('windowOpen', onOpen);
        setTimeout(() => {
            bot.removeListener('windowOpen', onOpen);
            resolve(null);
        }, PORTABLE_TABLE_CONFIG.openTimeoutMs);
    });
    bot.setControlState('sneak', true);
    try {
        await sleep(PORTABLE_TABLE_CONFIG.sneakWaitMs);
        bot.swingArm('right');
        const first = await opened;
        if (!first) return null;
        // 伺服器有時一下開兩次視窗，mineflayer 每次都建一個新的；等一下，用「現在開著的」那個
        await sleep(PORTABLE_TABLE_CONFIG.settleMs);
        const window = bot.currentWindow;
        if (!window) return null;
        if (!isCraftingWindow(window)) {
            bot.closeWindow(window); // 打開的不是工作台（例如對到箱子），關掉
            return null;
        }
        return window;
    } finally {
        bot.setControlState('sneak', false);
        await bot.look(yaw, pitch, true); // 轉回原本的方向（stay 的 face）
    }
}

/**
 * 附近可以換過去再試的位置：腳下是實心方塊、身體兩格是空的、頭上再 3 格也是空的（往上看才對得到空氣）。
 * 只找同一層和上下 1 層，離現在 minDist～maxDist 格，近的排前面。
 * @returns {Array<{x:number,y:number,z:number}>} 方塊座標（站上去的那格）
 */
function findOpenSpots(bot, { minDist = 2, maxDist = 5, limit = 6 } = {}) {
    const here = bot.entity.position.floored();
    const isEmpty = (x, y, z) => {
        const b = bot.blockAt(here.offset(x, y, z));
        return Boolean(b) && b.boundingBox === 'empty' && !/water|lava/.test(b.name);
    };
    const isFloor = (x, y, z) => {
        const b = bot.blockAt(here.offset(x, y, z));
        return Boolean(b) && b.boundingBox === 'block';
    };
    const spots = [];
    for (let dx = -maxDist; dx <= maxDist; dx++) {
        for (let dz = -maxDist; dz <= maxDist; dz++) {
            const d = Math.hypot(dx, dz);
            if (d < minDist || d > maxDist) continue;
            for (const dy of [0, 1, -1]) {
                if (!isFloor(dx, dy - 1, dz)) continue;
                let open = true;
                for (let h = 0; h < 5 && open; h++) open = isEmpty(dx, dy + h, dz);
                if (!open) continue;
                spots.push({ x: here.x + dx, y: here.y + dy, z: here.z + dz, d: d + Math.abs(dy) });
                break;
            }
        }
    }
    spots.sort((a, b) => a.d - b.d);
    return spots.slice(0, limit).map(({ x, y, z }) => ({ x, y, z }));
}

module.exports = { openPortableTable, findOpenSpots, candidateAngles, isCraftingWindow, PORTABLE_TABLE_CONFIG };
