// 材料站：/warp 過去 → BOT 站在 Y=46 → 找 Y=40 那層擺著的「樣品方塊」（例如音階盒）→
// 同一個 x、z、Y=45 的界伏盒就是放這種材料的，打開拿出來。
const config = require('../../config');
const signChest = require('../mining/signChest'); // 用 signChest.runChestTransaction 呼叫，測試才換得掉
const { waitForCondition } = require('../core/utils');

const STATION_CONFIG = {
    searchDistance: 64,  // 找樣品方塊的範圍
    searchCount: 512,
    teleportCheckY: 3,   // 傳送後高度離 standY 超過這麼多，當成沒傳送成功
    nextBoxWaitMs: 5000, // 一盒拿空後，等卸盒機彈出下一盒
    maxBoxes: 10         // 一趟最多開幾盒（背包裝滿大約 2 盒）
};

// 物品和放在地上的方塊名稱不一樣的：樣品用地上的方塊找。紅石粉灑在地板上面，所以多找上面一層
const MARKER_BLOCKS = {
    redstone: { block: 'redstone_wire', extraY: [1] }
};

function station() {
    return config.BUILD.MATERIAL_STATION;
}

function countItem(bot, name) {
    return bot.inventory.items().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
}

/** 背包還放得下幾個這種物品（空格 × 一組的數量 + 沒滿的同種格）。 */
function freeSpaceFor(bot, name) {
    const stackSize = (bot.registry.itemsByName[name] && bot.registry.itemsByName[name].stackSize) || 64;
    const partial = bot.inventory.items().filter((it) => it.name === name).reduce((sum, it) => sum + (stackSize - it.count), 0);
    return bot.inventory.emptySlotCount() * stackSize + partial;
}

/**
 * 在材料站找這種材料的界伏盒。
 * @returns {{box: any|null, reason?: string}}
 */
function findMaterialBox(bot, name) {
    const marker = MARKER_BLOCKS[name] || { block: name, extraY: [] };
    const blockType = bot.registry.blocksByName[marker.block];
    if (!blockType) return { box: null, reason: `${name} 不是方塊，材料站用不了樣品方塊找` };
    const { markerY, boxY } = station();
    const levels = [markerY, ...marker.extraY.map((dy) => markerY + dy)];
    const markers = bot.findBlocks({ matching: blockType.id, maxDistance: STATION_CONFIG.searchDistance, count: STATION_CONFIG.searchCount })
        .filter((pos) => levels.includes(pos.y));
    if (markers.length === 0) return { box: null, reason: `材料站 Y=${levels.join('/')} 找不到 ${marker.block} 樣品` };
    const here = bot.entity.position;
    markers.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    const found = markers[0];
    const box = bot.blockAt(found.offset(0, boxY - found.y, 0));
    if (!box || !box.name.endsWith('shulker_box')) {
        return { box: null, reason: `樣品 (${found.x}, ${found.y}, ${found.z}) 上面 Y=${boxY} 不是界伏盒（是 ${box ? box.name : '沒載入'}）` };
    }
    return { box };
}

/**
 * 開一次界伏盒拿材料：最多拿到身上有 goalTotal 個（也受盒裡數量、背包空間限制）。
 * @returns {Promise<{ok: boolean, available: number, took: number, reason?: string}>}
 *   available：開盒時盒裡有幾個；took：這次打算拿幾個（拿完 available === took 代表盒子空了）
 */
async function takeFromBox(bot, box, name, goalTotal, isActive) {
    let available = 0;
    let took = 0;
    let goal = countItem(bot, name);
    const result = await signChest.runChestTransaction(bot, box, {
        label: '材料站',
        isCancelled: () => !isActive(),
        work: async (window) => {
            available = window.containerItems().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
            const have = countItem(bot, name);
            took = Math.max(0, Math.min(goalTotal - have, available, freeSpaceFor(bot, name)));
            goal = have + took;
            console.log(`📦 [建築] 界伏盒 ${box.position} 有 ${name} × ${available}，拿 ${took}`);
            if (took > 0) await window.withdraw(bot.registry.itemsByName[name].id, null, took);
            return undefined;
        },
        isDone: () => countItem(bot, name) >= goal
    });
    return { ok: result.ok, available, took, reason: result.reason };
}

function isShulkerBox(block) {
    return Boolean(block) && block.name.endsWith('shulker_box');
}

/**
 * 一盒拿空後等卸盒機彈出下一盒：看到舊盒子不見、新盒子出現就馬上通過；
 * 一直沒看到「不見」（換得太快沒抓到）就等滿時間，那格是界伏盒也算通過。
 * @returns {Promise<boolean>}
 */
async function waitForNextBox(bot, boxPos, isActive) {
    let wentAway = false;
    const swapped = await waitForCondition(() => {
        const present = isShulkerBox(bot.blockAt(boxPos));
        if (!present) wentAway = true;
        return wentAway && present;
    }, STATION_CONFIG.nextBoxWaitMs, () => !isActive(), 100);
    return swapped || (isActive() && isShulkerBox(bot.blockAt(boxPos)));
}

/**
 * 去材料站拿 count 個 name（背包放不下就拿到滿）。
 * 卸盒機：一盒拿空後會彈出下一盒（新盒子保證有貨），所以拿空時原地等最多 nextBoxWaitMs，看到新盒子彈出就通過，
 * 材料還不夠才打開新盒子繼續拿；等不到就回傳 restock，請主人補貨。已經拿到一些的話仍算成功，先拿去蓋。
 * @returns {Promise<{ok: boolean, got: number, reason?: string, restock?: string}>}
 */
async function fetchMaterial(bot, name, count, isActive) {
    const { warp, standY } = station();
    const before = countItem(bot, name);
    const goalTotal = before + count;
    console.log(`📦 [建築] 去材料站拿 ${name} × ${count}（身上 ${before}）：${warp}`);
    bot.chat(warp);
    await waitForCondition(() => !isActive(), config.TELEPORT_WAIT_MS, () => false, 200);
    if (!isActive()) return { ok: false, got: 0, reason: '已停止' };
    if (Math.abs(bot.entity.position.y - standY) > STATION_CONFIG.teleportCheckY) {
        return { ok: false, got: 0, reason: `傳送後在 Y=${Math.floor(bot.entity.position.y)}，不是材料站的 Y=${standY}（${warp} 沒成功？）` };
    }

    const found = findMaterialBox(bot, name);
    if (!found.box) return { ok: false, got: 0, reason: found.reason };
    const boxPos = found.box.position;

    let restock = null;
    let error = null;
    for (let boxNo = 1; boxNo <= STATION_CONFIG.maxBoxes; boxNo++) {
        const box = bot.blockAt(boxPos);
        if (!isShulkerBox(box)) {
            restock = `材料站的 ${name} 界伏盒不見了（${boxPos}），請補貨`;
            break;
        }
        const taken = await takeFromBox(bot, box, name, goalTotal, isActive);
        if (!isActive()) return { ok: false, got: countItem(bot, name) - before, reason: '已停止' };
        if (taken.available === 0) {
            restock = `材料站的 ${name} 界伏盒是空的（${boxPos}），請補貨`;
            break;
        }
        if (!taken.ok) {
            error = `拿材料失敗：${taken.reason}`;
            break;
        }
        if (taken.took < taken.available) break; // 盒子還有貨：拿夠了或背包滿了
        // 這盒拿空了：等卸盒機彈出下一盒
        console.log(`📦 [建築] 這盒拿空了，等卸盒機彈出下一盒（最多 ${STATION_CONFIG.nextBoxWaitMs / 1000} 秒）`);
        const popped = await waitForNextBox(bot, boxPos, isActive);
        if (!isActive()) return { ok: false, got: countItem(bot, name) - before, reason: '已停止' };
        if (!popped) {
            restock = `材料站的 ${name} 等了 ${STATION_CONFIG.nextBoxWaitMs / 1000} 秒沒有彈出新的界伏盒（${boxPos}），請補貨`;
            break;
        }
        console.log('📦 [建築] 新盒子彈出來了');
        if (countItem(bot, name) >= goalTotal || freeSpaceFor(bot, name) === 0) break; // 夠了，不用再開
    }

    const got = countItem(bot, name) - before;
    if (restock) console.log(`📦 [建築] ${restock}`);
    console.log(`📦 [建築] 拿到 ${name} × ${got}，身上共 ${countItem(bot, name)}`);
    if (got > 0) return { ok: true, got, restock };
    return { ok: false, got, reason: restock || error || '沒拿到材料', restock };
}

module.exports = { STATION_CONFIG, fetchMaterial, findMaterialBox, countItem, freeSpaceFor, MARKER_BLOCKS };
