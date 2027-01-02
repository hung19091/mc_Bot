// 材料站：/warp 過去 → BOT 站在 Y=46 → 找 Y=40 那層擺著的「樣品方塊」（例如音階盒）→
// 同一個 x、z、Y=45 的界伏盒就是放這種材料的，打開拿出來。
const config = require('../../config');
const blink = require('../core/blink');
const { shapedKind, markerBlocksFor } = require('./blockNames');
const signChest = require('../mining/signChest'); // 用 signChest.runChestTransaction 呼叫，測試才換得掉
const hover = require('./hover');
const movement = require('../task/movement');
const { goals, Movements } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { isSpaceClear } = require('../task/flight');
const { waitForCondition, withTimeout, errorMessage, haltBot } = require('../core/utils');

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
    approach: true,             // 開盒、按按鈕前先站好；測試關掉
    // 站位：材料站踩在玻璃上就搆得到所有盒子和按鈕，只在玻璃上走（地板有凹槽，踩下去會卡住）
    standBlock: 'glass',        // 腳下是這種方塊（在 standY − 1 那層）的位置才站
    standSearch: 10,            // 以盒子為中心，往外找幾格內的玻璃
    standReach: 5.5,            // 眼睛到盒子／按鈕中心這麼近就不用再走（伺服器允許的距離比原版手長寬一點）
    standWalkTimeoutMs: 15000
};

// 物品和放在地上的方塊名稱不一樣的：樣品用地上的方塊找（blocks 列的都算）。
// 不是完整方塊的樣品（紅石粉、火把、鐵軌、按鈕、拉桿…）放在地板上面，所以多找上面一層
const MARKER_BLOCKS = {
    redstone: { blocks: ['redstone_wire'] },
    redstone_torch: { blocks: ['redstone_torch', 'redstone_wall_torch'] },
    torch: { blocks: ['torch', 'wall_torch'] },
    soul_torch: { blocks: ['soul_torch', 'soul_wall_torch'] },
    // 水桶：樣品是裝滿水的鍋釜（水源會流，不能當樣品）
    water_bucket: { blocks: ['water_cauldron'] }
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
const FRAME_NAMES = new Set(['item_frame', 'glow_item_frame']);
const FRAME_ITEM_INDEX = 8; // 1.20.4 展示框的 metadata：第 8 個是框裡的物品

/** 展示框裡放的物品名稱；空的或讀不到回傳 null。 */
function frameItemName(bot, entity) {
    const meta = entity && entity.metadata;
    if (!meta) return null;
    const values = [meta[FRAME_ITEM_INDEX], ...Object.values(meta)];
    for (const v of values) {
        if (!v || typeof v !== 'object' || v.present === false) continue;
        if (typeof v.name === 'string') return v.name;
        const id = v.itemId !== undefined ? v.itemId : v.type;
        if (id !== undefined && id !== null && id >= 0 && bot.registry.items && bot.registry.items[id]) return bot.registry.items[id].name;
    }
    return null;
}

const isShulker = (block) => Boolean(block) && block.name.endsWith('shulker_box');

/**
 * 展示框當樣品：材料站附近、框裡放著 name 的展示框。界伏盒在框的正上方 boxY 那層，或框就掛在界伏盒上（貼著的 6 格）。
 * 地板到處都是光源這種（樣品方塊跟地板分不出來）就用展示框。沒有展示框回傳 null。
 */
function findFrameBox(bot, name) {
    if (!bot.entities) return null;
    const { boxY } = station();
    const here = bot.entity.position;
    const frames = Object.values(bot.entities)
        .filter((e) => e && FRAME_NAMES.has(e.name) && e.position && e.position.distanceTo(here) <= STATION_CONFIG.searchDistance && frameItemName(bot, e) === name)
        .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here));
    if (frames.length === 0) return null;
    const problems = [];
    for (const frame of frames) {
        const cell = frame.position.floored();
        const above = new Vec3(cell.x, boxY, cell.z);
        const candidates = [above, ...[[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map(([x, y, z]) => cell.offset(x, y, z))];
        const boxPos = candidates.find((p) => isShulker(bot.blockAt(p)));
        if (boxPos) return { box: bot.blockAt(boxPos), boxPos, frame: cell };
        const top = bot.blockAt(above);
        problems.push(`展示框 (${cell.x}, ${cell.y}, ${cell.z}) 正上方 Y=${boxY} 和貼著的格子都不是界伏盒（正上方是 ${top ? top.name : '沒載入'}）`);
    }
    return { box: null, boxPos: new Vec3(frames[0].position.floored().x, boxY, frames[0].position.floored().z), reason: problems[0] };
}

function findMaterialBox(bot, name) {
    // 先找展示框：框裡放什麼就是什麼的樣品（地板到處是光源時，樣品方塊分不出來）
    const framed = findFrameBox(bot, name);
    if (framed && framed.box) return framed;
    // 告示牌、旗幟、頭顱的樣品可能立著也可能貼在牆上（oak_sign、oak_wall_sign 都算）
    const markerNames = (MARKER_BLOCKS[name] || { blocks: markerBlocksFor(name) }).blocks;
    const blockTypes = markerNames.map((n) => bot.registry.blocksByName[n]).filter(Boolean);
    if (blockTypes.length === 0) return framed || { box: null, reason: `${name} 不是方塊，材料站用不了樣品方塊找` };
    const { markerY, boxY } = station();
    // 樓梯、半磚、柵欄、燈籠的樣品也可能擺在地板上面
    const fullBlock = blockTypes.every((t) => t.boundingBox === 'block') && !shapedKind(name);
    const levels = fullBlock ? [markerY] : [markerY, markerY + 1];
    const markers = bot.findBlocks({ matching: blockTypes.map((t) => t.id), maxDistance: STATION_CONFIG.searchDistance, count: STATION_CONFIG.searchCount })
        .filter((pos) => levels.includes(pos.y));
    if (markers.length === 0) return framed || { box: null, reason: `材料站 Y=${levels.join('/')} 找不到 ${markerNames[0]} 樣品` };
    const here = bot.entity.position;
    markers.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    // 挑「正上方真的有界伏盒」的樣品：地板拿來照明的光源這種同名方塊上面沒有盒子，不算
    const withBox = markers.find((m) => isShulker(bot.blockAt(m.offset(0, boxY - m.y, 0))));
    if (withBox) return { box: bot.blockAt(withBox.offset(0, boxY - withBox.y, 0)), boxPos: withBox.offset(0, boxY - withBox.y, 0) };
    if (framed) return framed; // 有展示框但盒子不在：照展示框的位置回報（補貨按鈕也照那裡找）
    const found = markers[0];
    const boxPos = found.offset(0, boxY - found.y, 0);
    const box = bot.blockAt(boxPos);
    const more = markers.length > 1 ? `；附近 ${markers.length} 格 ${markerNames[0]} 上面都沒有界伏盒${name === 'light' ? '（地板的照明光源分不出來，樣品請改用展示框放光源）' : ''}` : '';
    return { box: null, boxPos, reason: `樣品 (${found.x}, ${found.y}, ${found.z}) 上面 Y=${boxY} 不是界伏盒（是 ${box ? box.name : '沒載入'}）${more}` };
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
            navigate: !STATION_CONFIG.approach, // 已經站好了（踩在玻璃上），開盒前不要再走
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

const EYE_HEIGHT = 1.62;

function eyeDistance(feet, target) {
    return feet.offset(0, EYE_HEIGHT, 0).distanceTo(target.offset(0.5, 0.5, 0.5));
}

/** 腳下（standY − 1 那層）是玻璃。 */
function isOnStandBlock(bot, feet = bot.entity.position) {
    const below = bot.blockAt(feet.floored().offset(0, -1, 0));
    return Boolean(below) && below.name === STATION_CONFIG.standBlock;
}

/**
 * target（盒子或按鈕）附近、眼睛離它最近的玻璃站位（腳的位置，格子正中央，身體塞得下）；找不到回傳 null。
 * @returns {{feet: Vec3, distance: number}|null}
 */
function findStandSpot(bot, target) {
    const y = station().standY - 1;
    const r = STATION_CONFIG.standSearch;
    let best = null;
    for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
            const block = bot.blockAt(new Vec3(target.x + dx, y, target.z + dz));
            if (!block || block.name !== STATION_CONFIG.standBlock) continue;
            const feet = new Vec3(target.x + dx + 0.5, y + 1, target.z + dz + 0.5);
            if (!isSpaceClear(bot, feet)) continue;
            const distance = eyeDistance(feet, target);
            if (!best || distance < best.distance) best = { feet, distance };
        }
    }
    return best;
}

/**
 * pathfinder 每走一步會拿「腳那格」和「頭那格」來問成本（頭那格也問：safeOrBreak 會算它）。
 * 腳那格（站的那層）：底下是玻璃才 0；頭那格（上一層）：0；其他高度（跳上去、掉下去）：100 = 不准走。
 * 以前頭那格也去看「底下是不是玻璃」，底下是腳那格的空氣 → 每一步都 100，整條路都算不出來。
 */
function glassStepCost(bot) {
    const feetY = station().standY;
    return (block) => {
        if (!block || !block.position) return 100;
        const y = block.position.y;
        if (y === feetY) return isOnStandBlock(bot, block.position) ? 0 : 100;
        if (y === feetY + 1) return 0;
        return 100;
    };
}

/** 只踩玻璃走到 feet：每一步落腳處不是玻璃的成本設到最高，pathfinder 就不會走下去。走完把原本的走法設定還回去。 */
async function walkOnStandBlock(bot, feet) {
    const previous = bot.pathfinder.movements;
    const movements = glassMovements(bot);
    bot.pathfinder.setMovements(movements);
    try {
        haltBot(bot);
        await withTimeout(bot.pathfinder.goto(new goals.GoalBlock(Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z))),
            STATION_CONFIG.standWalkTimeoutMs, 'NavigationTimeout');
        // 算不出路線時 goto 不會丟錯、直接結束（BOT 原地不動），這裡自己看有沒有走到
        if (!bot.entity.position.floored().equals(feet.floored())) return { ok: false, reason: '算不出只踩玻璃的路' };
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: errorMessage(err) };
    } finally {
        haltBot(bot);
        if (previous) bot.pathfinder.setMovements(previous);
    }
}

/**
 * 站到玻璃上手搆得到 target 的地方：已經站在玻璃上、又搆得到就不動；不然沿著玻璃走到離它最近的那塊玻璃。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function standOnGlassNear(bot, target, isActive) {
    if (isOnStandBlock(bot) && eyeDistance(bot.entity.position, target) <= STATION_CONFIG.standReach) return { ok: true };
    const spot = findStandSpot(bot, target);
    if (!spot) return { ok: false, reason: `${target} 附近 ${STATION_CONFIG.standSearch} 格內沒有 ${STATION_CONFIG.standBlock} 可以站` };
    if (spot.distance > STATION_CONFIG.standReach) {
        return { ok: false, reason: `離 ${target} 最近的 ${STATION_CONFIG.standBlock} 也有 ${spot.distance.toFixed(1)} 格，搆不到` };
    }
    const walk = await walkOnStandBlock(bot, spot.feet);
    if (!isActive()) return { ok: false, reason: '已停止' };
    const now = bot.entity.position;
    if (isOnStandBlock(bot) && eyeDistance(now, target) <= STATION_CONFIG.standReach) {
        console.log(`📦 [材料站] 沿著玻璃走到 ${fmt(now)}，搆得到 ${target}`);
        return { ok: true };
    }
    return { ok: false, reason: `沿著玻璃走到 ${spot.feet} 失敗（${walk.reason || '走完還是搆不到'}）` };
}

/**
 * 站到搆得到盒子的地方：先照主人說的「踩在玻璃上就搆得到」，沿著玻璃走；
 * 玻璃這條路不行，才用舊辦法：走過去，走不到就交給建築的 getWithinReach（飛過去 → /cgm → 再走一次）。
 * @returns {Promise<{ok: boolean, flying?: boolean, reason?: string}>} flying：還浮在空中，開完盒要落地
 */
async function approachBox(bot, boxPos, isActive) {
    if (!STATION_CONFIG.approach) return { ok: true };
    const glass = await standOnGlassNear(bot, boxPos, isActive);
    if (glass.ok || !isActive()) return glass;
    console.log(`⚠️ [材料站] ${glass.reason}｜${describeBotSpot(bot, boxPos)}，改用走的／飛的`);
    if (hover.canReachFrom(bot.entity.position, boxPos)) return { ok: true };
    const goal = new hover.GoalReachCell(boxPos);
    await blink.blinkTravel(bot, goal, { isActive, label: '材料站瞬移' }); // 開了瞬移先跳過去，剩下的照常走
    const walk = hover.canReachFrom(bot.entity.position, boxPos) ? { ok: true } : await movement.planAndWalk(bot, goal, isActive);
    if (!isActive()) return { ok: false, reason: '已停止' };
    if (hover.canReachFrom(bot.entity.position, boxPos)) return { ok: true };
    console.log(`⚠️ [材料站] 走不到盒子 ${boxPos} 旁邊（${walk.reason || '走完還是搆不到'}）｜${describeBotSpot(bot, boxPos)}，改用飛的`);
    const reach = await hover.getWithinReach(bot, boxPos, isActive, {});
    if (!reach.ok) return { ok: false, reason: `走不到盒子旁邊：${reach.reason}` };
    console.log(`📦 [材料站] ${reach.spectated ? '/cgm 穿牆' : reach.flying ? '飛' : '走'}到盒子旁邊了｜${describeBotSpot(bot, boxPos)}`);
    return { ok: true, flying: reach.flying };
}

/** 只踩玻璃的走法：不挖、不墊方塊、不跑酷，腳下不是玻璃的格子不准走。 */
function glassMovements(bot) {
    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.allowParkour = false;
    movements.exclusionAreasStep.push(glassStepCost(bot));
    return movements;
}

// 用物件包起來呼叫，測試才換得掉
const nav = { approachBox, standOnGlassNear };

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
    if (STATION_CONFIG.approach) {
        const glass = await nav.standOnGlassNear(bot, button.position, isActive);
        if (!glass.ok) console.log(`⚠️ [材料站] 走到補貨按鈕旁邊失敗，直接試著按：${glass.reason}`);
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

module.exports = { STATION_CONFIG, fetchMaterial, findMaterialBox, frameItemName, findRestockButton, findStandSpot, glassMovements, countItem, freeSpaceFor, MARKER_BLOCKS, nav };
