// 材料站：/warp 過去 → BOT 站在 Y=46 → 找 Y=40 那層擺著的「樣品方塊」（例如音階盒）→
// 同一個 x、z、Y=45 的界伏盒就是放這種材料的，打開拿出來。
const config = require('../../config');
const signChest = require('../mining/signChest'); // 用 signChest.runChestTransaction 呼叫，測試才換得掉
const hover = require('./hover');
const movement = require('../task/movement');
const { goals } = require('mineflayer-pathfinder');
const { waitForCondition, withTimeout, errorMessage } = require('../core/utils');

const STATION_CONFIG = {
    searchDistance: 64,  // 找樣品方塊的範圍
    searchCount: 512,
    teleportCheckY: 3,   // 傳送後高度離 standY 超過這麼多，當成沒傳送成功
    nextBoxWaitMs: 5000, // 一盒拿空後，等卸盒機彈出下一盒
    maxBoxes: 10,        // 一趟最多開幾盒（背包裝滿大約 2 盒）
    // 手動補貨按鈕：等不到新盒子時按一下再等一次，還是沒有才算缺貨。
    // 位置：跟界伏盒同一個 z、高一格、x 差 ±2 格
    restockButton: 'birch_button',
    buttonOffsets: [[2, 1, 0], [-2, 1, 0]],
    buttonReach: 4.3,           // 眼睛離按鈕這麼近才按，太遠先走過去
    buttonWalkTimeoutMs: 8000,
    approach: true              // 開盒前先確定搆得到（走不過去就飛、/cgm）；測試關掉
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

function fmt(pos) {
    return `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`;
}

/** 小黑窗用：BOT 站在哪、跟盒子的相對位置（有沒有正好站在盒子上方）、腳下是什麼。 */
function describeBotSpot(bot, boxPos) {
    const pos = bot.entity.position;
    const feet = pos.floored();
    const below = bot.blockAt(feet.offset(0, -1, 0));
    const sameColumn = feet.x === boxPos.x && feet.z === boxPos.z;
    const horizontal = Math.hypot(pos.x - (boxPos.x + 0.5), pos.z - (boxPos.z + 0.5)).toFixed(1);
    const relation = sameColumn ? '⚠️ 正好站在盒子正上方' : `離盒子水平 ${horizontal} 格`;
    return `BOT 在 ${fmt(pos)}，${relation}，腳下是 ${below ? below.name : '沒載入'}`;
}

function countShulkers(bot) {
    return bot.inventory.items().filter((it) => it.name.endsWith('shulker_box')).reduce((sum, it) => sum + it.count, 0);
}

/** 拿材料這段時間 BOT 撿到什麼都記下來（看是不是把卸盒機推掉的空盒吸走了）。 */
function watchPickups(bot) {
    const picked = [];
    if (typeof bot.on !== 'function') return { picked, stop: () => { } };
    const onCollect = (collector, collected) => {
        if (!bot.entity || collector !== bot.entity) return;
        let item = null;
        try { item = collected && typeof collected.getDroppedItem === 'function' ? collected.getDroppedItem() : null; } catch (e) { }
        const name = item ? item.name : '不明物品';
        picked.push(name);
        console.log(`🧲 [材料站] BOT 吸到 ${name}${item ? ` × ${item.count}` : ''}，在 ${fmt(bot.entity.position)}${name.endsWith('shulker_box') ? '（⚠️ 是界伏盒：可能吸走了卸盒機推掉的空盒）' : ''}`);
    };
    bot.on('playerCollect', onCollect);
    return { picked, stop: () => bot.removeListener('playerCollect', onCollect) };
}

/**
 * 在材料站找這種材料的界伏盒。
 * @returns {{box: any|null, boxPos?: any, reason?: string}} boxPos：找到樣品時盒子應該在的位置（盒子不在也有）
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
    const boxPos = found.offset(0, boxY - found.y, 0);
    const box = bot.blockAt(boxPos);
    if (!box || !box.name.endsWith('shulker_box')) {
        return { box: null, boxPos, reason: `樣品 (${found.x}, ${found.y}, ${found.z}) 上面 Y=${boxY} 不是界伏盒（是 ${box ? box.name : '沒載入'}）` };
    }
    return { box, boxPos };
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
    const near = await nav.approachBox(bot, box.position, isActive);
    if (!near.ok) return { ok: false, available: -1, took: 0, reason: near.reason };
    let result;
    try {
        result = await openAndTake();
    } finally {
        if (near.flying) await hover.endHover(bot);
    }
    return { ok: result.ok, available, took, reason: result.reason };

    function openAndTake() {
        return signChest.runChestTransaction(bot, box, {
        label: '材料站',
        isCancelled: () => !isActive(),
        work: async (window) => {
            available = window.containerItems().filter((it) => it.name === name).reduce((sum, it) => sum + it.count, 0);
            const have = countItem(bot, name);
            took = Math.max(0, Math.min(goalTotal - have, available, freeSpaceFor(bot, name)));
            goal = have + took;
            console.log(`📦 [建築] 界伏盒 ${box.position} 有 ${name} × ${available}，拿 ${took}｜開盒時 ${describeBotSpot(bot, box.position)}`);
            if (took > 0) await window.withdraw(bot.registry.itemsByName[name].id, null, took);
            return undefined;
        },
        isDone: () => countItem(bot, name) >= goal
        });
    }
}

/**
 * 走到手搆得到盒子的地方。材料站地板高高低低（有凹槽），pathfinder 有時跳不上一格就卡住：
 * 先走，走不到就交給建築的 getWithinReach（飛過去 → /cgm → 再走一次）。
 * @returns {Promise<{ok: boolean, flying?: boolean, reason?: string}>} flying：還浮在空中，開完盒要落地
 */
async function approachBox(bot, boxPos, isActive) {
    if (!STATION_CONFIG.approach || hover.canReachFrom(bot.entity.position, boxPos)) return { ok: true };
    const walk = await movement.planAndWalk(bot, new hover.GoalReachCell(boxPos), isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };
    if (hover.canReachFrom(bot.entity.position, boxPos)) return { ok: true };
    console.log(`⚠️ [材料站] 走不到盒子 ${boxPos} 旁邊（${walk.reason || '走完還是搆不到'}）｜${describeBotSpot(bot, boxPos)}，改用飛的`);
    const reach = await hover.getWithinReach(bot, boxPos, isActive, {});
    if (!reach.ok) return { ok: false, reason: `走不到盒子旁邊：${reach.reason}` };
    console.log(`📦 [材料站] ${reach.spectated ? '/cgm 穿牆' : reach.flying ? '飛' : '走'}到盒子旁邊了｜${describeBotSpot(bot, boxPos)}`);
    return { ok: true, flying: reach.flying };
}

// 用物件包起來呼叫，測試才換得掉
const nav = { approachBox };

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
    const since = Date.now();
    let lastName = null;
    const swapped = await waitForCondition(() => {
        const block = bot.blockAt(boxPos);
        const name = block ? block.name : '沒載入';
        if (name !== lastName) {
            // 盒子那格每次變化都記下來（被推走、彈出新盒、活塞頭…），看卸盒機卡在哪一步
            console.log(`📦 [材料站] +${((Date.now() - since) / 1000).toFixed(1)} 秒：盒子那格 ${boxPos} 是 ${name}`);
            lastName = name;
        }
        const present = isShulkerBox(block);
        if (!present) wentAway = true;
        return wentAway && present;
    }, STATION_CONFIG.nextBoxWaitMs, () => !isActive(), 100);
    console.log(`📦 [材料站] 等完：${describeBotSpot(bot, boxPos)}`);
    return swapped || (isActive() && isShulkerBox(bot.blockAt(boxPos)));
}

/** 盒子旁邊的手動補貨按鈕；找不到回傳 null。 */
function findRestockButton(bot, boxPos) {
    for (const [dx, dy, dz] of STATION_CONFIG.buttonOffsets) {
        const block = bot.blockAt(boxPos.offset(dx, dy, dz));
        if (block && block.name === STATION_CONFIG.restockButton) return block;
    }
    return null;
}

/**
 * 按手動補貨按鈕，再等一次新盒子彈出。
 * @returns {Promise<{popped: boolean, reason?: string}>} reason：沒按成的原因
 */
async function pressRestockButton(bot, boxPos, isActive) {
    const button = findRestockButton(bot, boxPos);
    if (!button) {
        const spots = STATION_CONFIG.buttonOffsets.map(([dx, dy, dz]) => `${boxPos.offset(dx, dy, dz)}`).join(' 或 ');
        console.log(`📦 [材料站] 盒子旁邊找不到補貨按鈕（${STATION_CONFIG.restockButton}，應該在 ${spots}）`);
        return { popped: false, reason: '找不到補貨按鈕' };
    }
    const eye = () => bot.entity.position.offset(0, 1.62, 0);
    if (eye().distanceTo(button.position.offset(0.5, 0.5, 0.5)) > STATION_CONFIG.buttonReach && bot.pathfinder) {
        try {
            await withTimeout(bot.pathfinder.goto(new goals.GoalLookAtBlock(button.position, bot.world)), STATION_CONFIG.buttonWalkTimeoutMs, 'NavigationTimeout');
        } catch (err) {
            console.log(`⚠️ [材料站] 走到補貨按鈕失敗，直接試著按：${errorMessage(err)}`);
        }
    }
    if (!isActive()) return { popped: false, reason: '已停止' };
    try {
        await bot.activateBlock(bot.blockAt(button.position));
    } catch (err) {
        return { popped: false, reason: `按不到補貨按鈕：${errorMessage(err)}` };
    }
    console.log(`🔘 [材料站] 按了補貨按鈕 ${button.position}｜${describeBotSpot(bot, boxPos)}，再等 ${STATION_CONFIG.nextBoxWaitMs / 1000} 秒`);
    return { popped: await waitForNextBox(bot, boxPos, isActive) };
}

/**
 * 去材料站拿 count 個 name（背包放不下就拿到滿）。
 * 卸盒機：一盒拿空後會彈出下一盒（新盒子保證有貨），所以拿空時原地等最多 nextBoxWaitMs，看到新盒子彈出就通過，
 * 材料還不夠才打開新盒子繼續拿；等不到就回傳 restock，請主人補貨。已經拿到一些的話仍算成功，先拿去蓋。
 * 一趟拿好幾種材料時，第二種起傳 { warp: false }（已經在材料站了，不用再傳送）。
 * @returns {Promise<{ok: boolean, got: number, reason?: string, restock?: string, atStation?: boolean}>}
 *   atStation：false 代表根本沒到材料站（傳送失敗、已停止），這趟其他材料也不用拿了
 */
async function fetchMaterial(bot, name, count, isActive, { warp: doWarp = true } = {}) {
    const { warp, standY } = station();
    const before = countItem(bot, name);
    const goalTotal = before + count;
    if (doWarp) {
        console.log(`📦 [建築] 去材料站拿 ${name} × ${count}（身上 ${before}）：${warp}`);
        bot.chat(warp);
        await waitForCondition(() => !isActive(), config.TELEPORT_WAIT_MS, () => false, 200);
    } else {
        console.log(`📦 [建築] 接著拿 ${name} × ${count}（身上 ${before}）`);
    }
    if (!isActive()) return { ok: false, got: 0, reason: '已停止', atStation: false };
    if (Math.abs(bot.entity.position.y - standY) > STATION_CONFIG.teleportCheckY) {
        return { ok: false, got: 0, atStation: false, reason: `傳送後在 Y=${Math.floor(bot.entity.position.y)}，不是材料站的 Y=${standY}（${warp} 沒成功？）` };
    }

    const found = findMaterialBox(bot, name);
    if (!found.box) {
        if (!found.boxPos) return { ok: false, got: 0, reason: found.reason };
        // 有樣品、盒子位置是空的：可能上次拿空後沒彈出新盒，按補貨按鈕叫一盒出來
        console.log(`📦 [材料站] ${found.reason}，按補貨按鈕試試`);
        const called = await pressRestockButton(bot, found.boxPos, isActive);
        if (!isActive()) return { ok: false, got: 0, reason: '已停止' };
        if (!called.popped) {
            const reason = `材料站的 ${name} 沒有界伏盒（${found.boxPos}），${called.reason ? `${called.reason}，` : '按了補貨按鈕也沒彈出，'}請補貨`;
            return { ok: false, got: 0, reason, restock: reason };
        }
        console.log('📦 [建築] 按了補貨按鈕，新盒子彈出來了');
    }
    const boxPos = found.boxPos;
    console.log(`📦 [材料站] ${name} 的盒子在 ${boxPos}｜傳送後 ${describeBotSpot(bot, boxPos)}`);

    const shulkersBefore = countShulkers(bot);
    const pickups = watchPickups(bot);
    try {
        return await takeFromStation(bot, name, boxPos, before, goalTotal, isActive);
    } finally {
        pickups.stop();
        const extra = countShulkers(bot) - shulkersBefore;
        console.log(`📦 [材料站] 離開前 ${describeBotSpot(bot, boxPos)}｜包包裡界伏盒 ${extra > 0 ? `多了 ${extra} 個（⚠️ 吸到空盒？）` : '沒有變多'}${pickups.picked.length ? `｜撿到：${pickups.picked.join('、')}` : ''}`);
    }
}

/** 從 boxPos 的界伏盒拿到身上有 goalTotal 個；拿空就等卸盒機彈出下一盒。 */
async function takeFromStation(bot, name, boxPos, before, goalTotal, isActive) {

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
        if (taken.available < 0) {
            error = `${name}：${taken.reason}`; // 走不到、飛不到：不是缺貨，不請主人補貨
            break;
        }
        if (!taken.ok) {
            // 開不了盒（逾時）不代表盒子是空的：不請主人補貨
            error = `拿材料失敗：${taken.reason}`;
            break;
        }
        if (taken.available === 0) {
            restock = `材料站的 ${name} 界伏盒是空的（${boxPos}），請補貨`;
            break;
        }
        if (taken.took < taken.available) break; // 盒子還有貨：拿夠了或背包滿了
        // 這盒拿空了：等卸盒機彈出下一盒
        console.log(`📦 [建築] 這盒拿空了，等卸盒機彈出下一盒（最多 ${STATION_CONFIG.nextBoxWaitMs / 1000} 秒）`);
        let popped = await waitForNextBox(bot, boxPos, isActive);
        if (!isActive()) return { ok: false, got: countItem(bot, name) - before, reason: '已停止' };
        let buttonNote = '';
        if (!popped) {
            // 卸盒機沒自己彈出：按手動補貨按鈕再等一次，還是沒有才算真的缺貨
            const called = await pressRestockButton(bot, boxPos, isActive);
            if (!isActive()) return { ok: false, got: countItem(bot, name) - before, reason: '已停止' };
            popped = called.popped;
            buttonNote = called.reason ? `（${called.reason}）` : '，按了補貨按鈕也沒有';
        }
        if (!popped) {
            restock = `材料站的 ${name} 等了 ${STATION_CONFIG.nextBoxWaitMs / 1000} 秒沒有彈出新的界伏盒${buttonNote}（${boxPos}），請補貨`;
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

module.exports = { STATION_CONFIG, fetchMaterial, findMaterialBox, findRestockButton, countItem, freeSpaceFor, MARKER_BLOCKS, nav };
