// 材料站：/warp 過去 → BOT 站在 Y=46 → 找 Y=40 那層擺著的「樣品方塊」（例如音階盒）→
// 同一個 x、z、Y=45 的界伏盒就是放這種材料的，打開拿出來。
const config = require('../../config');
const signChest = require('../mining/signChest'); // 用 signChest.runChestTransaction 呼叫，測試才換得掉
const { waitForCondition } = require('../core/utils');

const STATION_CONFIG = {
    searchDistance: 64,  // 找樣品方塊的範圍
    searchCount: 512,
    teleportCheckY: 3    // 傳送後高度離 standY 超過這麼多，當成沒傳送成功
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
 * 去材料站拿 count 個 name（背包放不下就拿到滿）。
 * @returns {Promise<{ok: boolean, got: number, reason?: string}>}
 */
async function fetchMaterial(bot, name, count, isActive) {
    const { warp, standY } = station();
    const before = countItem(bot, name);
    console.log(`📦 [建築] 去材料站拿 ${name} × ${count}（身上 ${before}）：${warp}`);
    bot.chat(warp);
    await waitForCondition(() => !isActive(), config.TELEPORT_WAIT_MS, () => false, 200);
    if (!isActive()) return { ok: false, got: 0, reason: '已停止' };
    if (Math.abs(bot.entity.position.y - standY) > STATION_CONFIG.teleportCheckY) {
        return { ok: false, got: 0, reason: `傳送後在 Y=${Math.floor(bot.entity.position.y)}，不是材料站的 Y=${standY}（${warp} 沒成功？）` };
    }

    const { box, reason } = findMaterialBox(bot, name);
    if (!box) return { ok: false, got: 0, reason };

    let goal = before + count; // 這次要讓身上變成幾個（第一次開盒後依盒裡的數量和背包空間修正）
    const result = await signChest.runChestTransaction(bot, box, {
        label: '材料站',
        isCancelled: () => !isActive(),
        work: async (window) => {
            const available = window.containerItems().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
            const have = countItem(bot, name) - before;
            const wanted = Math.min(count - have, available, freeSpaceFor(bot, name));
            goal = before + have + Math.max(wanted, 0);
            console.log(`📦 [建築] 界伏盒 ${box.position} 有 ${name} × ${available}，拿 ${wanted}`);
            if (available === 0 && have === 0) return `材料站的 ${name} 界伏盒空了`;
            if (wanted <= 0) return undefined;
            await window.withdraw(bot.registry.itemsByName[name].id, null, wanted);
            return undefined;
        },
        isDone: () => countItem(bot, name) >= goal
    });
    const got = countItem(bot, name) - before;
    if (!result.ok && got <= 0) return { ok: false, got, reason: `拿材料失敗：${result.reason}` };
    console.log(`📦 [建築] 拿到 ${name} × ${got}，身上共 ${countItem(bot, name)}`);
    return { ok: true, got };
}

module.exports = { fetchMaterial, findMaterialBox, countItem, freeSpaceFor, MARKER_BLOCKS };
