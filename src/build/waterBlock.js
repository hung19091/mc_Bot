// 水源：拿水桶對著目標格旁邊的實心方塊按右鍵倒水（不是放方塊）。
//   伺服器從 BOT 眼睛照面向找第一個碰到的方塊，水出現在被點的那一面外面那格，所以先轉頭對準「旁邊方塊朝目標格的那一面」。
//   隔空倒不行（一定要點到方塊）。流動的水（level 1～15）水源倒了會自己流出來，讀藍圖時就拿掉（blueprint.js）。
//   倒水有很多意外（沖掉紅石粉、火把，擋住走路），所以「全部蓋」不蓋水源，要主人單獨指定（bp build 水源）。
// 空桶：蓋完送回地下倉儲的佇列區 → 滿了放暫存區 → 滿了放基地倉儲區 → 都滿就傳送去丟雜物的地方丟掉。
const { Vec3 } = require('vec3');
const config = require('../../config');
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { waitForCondition, errorMessage, sleep } = require('../core/utils');
const { holdItem } = require('./holdItem');

const WATER = 'water';
const WATER_CONFIG = {
    lookTicks: 2,          // 轉頭後等幾個 tick 再倒，確定面向已經送給伺服器
    placeWaitMs: 1500,     // 倒了之後等伺服器回報那格變成水源
    warpWaitMs: 8000,      // 傳送後等多久
    loadWaitMs: 1500,      // 傳送到了再等區塊載入
    reach: 4.5             // 眼睛到點的那一面最遠多遠（伺服器的手長）
};

// 找撐的方塊的順序：底下優先（點頂面最穩），再來四邊，最後上面
const NEIGHBOURS = [
    new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)
];

/** 水源：level 0 的水，或氣泡柱（水源在氣泡柱正上方會自己變成氣泡柱，一樣是水源、一樣會往旁邊流）。 */
function isSource(block) {
    if (block && block.name === 'bubble_column') return true;
    return Boolean(block) && block.name === WATER && String(worldProps(block).level ?? '0') === '0';
}

/** 水桶倒得進去的格子：空氣或流動的水。 */
function isFillable(block) {
    return Boolean(block) && (AIR_NAMES.has(block.name) || (block.name === WATER && !isSource(block)));
}

function isSturdy(block) {
    return Boolean(block) && block.boundingBox === 'block' && !AIR_NAMES.has(block.name);
}

/** 倒水要點的方塊：旁邊第一個實心方塊（offset 是從目標格指向它）；沒有回傳 null。 */
function supportFor(bot, pos) {
    for (const offset of NEIGHBOURS) {
        const block = bot.blockAt(pos.plus(offset));
        if (isSturdy(block)) return { block, offset };
    }
    return null;
}

/**
 * 藍圖裡所有水源在現場的狀況。
 *   ok：已經是水源；placeable：空氣或流動的水、旁邊有實心方塊可以點；
 *   noBase：旁邊沒有實心方塊（等旁邊蓋好）；blocked：有別的方塊；unloaded：沒載入
 */
function surveyWater(bot, bp) {
    const result = { name: WATER, total: 0, ok: [], placeable: [], noBase: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== WATER) continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) result.unloaded.push(target);
        else if (isSource(block)) result.ok.push(target);
        else if (!isFillable(block)) result.blocked.push({ ...target, current: block.name });
        else if (!supportFor(bot, target.pos)) result.noBase.push(target);
        else result.placeable.push(target);
    }
    return result;
}

function describeWaterSurvey(s) {
    return `水源 ${s.total} 個：已經有 ${s.ok.length}、可以倒 ${s.placeable.length}、旁邊沒有方塊可以點 ${s.noBase.length}、`
        + `被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

const FACE_NORMALS = { 0: [0, -1, 0], 1: [0, 1, 0], 2: [0, 0, -1], 3: [0, 0, 1], 4: [-1, 0, 0], 5: [1, 0, 0] };
const EYE_HEIGHT = 1.62;

/** 所有可以點的撐的方塊（順序同 NEIGHBOURS）。 */
function supportsFor(bot, pos) {
    return NEIGHBOURS.map((offset) => ({ block: bot.blockAt(pos.plus(offset)), offset })).filter((s) => isSturdy(s.block));
}

/** 撐的方塊朝目標格那一面上的幾個瞄準點：中心，再來往四個角內縮一點（中心被擋住時換角度）。 */
function aimPoints(pos, offset) {
    const center = pos.offset(0.5 + offset.x * 0.5, 0.5 + offset.y * 0.5, 0.5 + offset.z * 0.5);
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].filter(([x, y, z]) => x * offset.x + y * offset.y + z * offset.z === 0);
    const d = 0.3;
    const [a, b] = axes;
    return [center, ...[[d, d], [d, -d], [-d, d], [-d, -d]].map(([u, v]) => center.offset(a[0] * u + b[0] * v, a[1] * u + b[1] * v, a[2] * u + b[2] * v))];
}

/**
 * 從眼睛看 aim：第一個碰到的是不是 support 朝目標格的那一面、在不在手長內（伺服器倒水就是照這條視線找）。
 * @returns {{clear: boolean, hit?: any, text?: string}}
 */
function sightTo(bot, eye, aim, support) {
    if (!bot.world || typeof bot.world.raycast !== 'function') return { clear: true }; // 測試用的假 BOT
    const dir = aim.minus(eye).normalize();
    const hit = bot.world.raycast(eye, dir, WATER_CONFIG.reach + 1);
    const want = support.offset.scaled(-1);
    if (!hit) return { clear: false, text: '視線碰不到方塊' };
    const normal = FACE_NORMALS[hit.face] || [0, 0, 0];
    const rightFace = normal[0] === want.x && normal[1] === want.y && normal[2] === want.z;
    if (!hit.position.equals(support.block.position) || !rightFace) {
        const landing = hit.position.offset(normal[0], normal[1], normal[2]);
        return { clear: false, hit, text: `會先碰到 ${hit.name} ${hit.position}，水會倒在 ${landing}` };
    }
    const dist = eye.distanceTo(hit.intersect || aim);
    if (dist > WATER_CONFIG.reach) return { clear: false, hit, text: `離那一面 ${dist.toFixed(1)} 格，太遠` };
    return { clear: true, hit };
}

/**
 * 在 target.pos 倒一桶水：拿水桶 → 找一條沒被擋住的視線（旁邊實心方塊朝這格的那一面，換面、換瞄準點）→ 右鍵 → 等那格變成水源。
 * 視線都被擋住就不倒（伺服器照視線找方塊，擋住的話水會倒到別格，例如地上）。
 * 倒出去了（水桶少了）但那格不是水源：misplaced，呼叫端累計幾次就停下。
 * @returns {Promise<{ok: boolean, method?: string, reason?: string, misplaced?: boolean}>}
 */
async function placeWater(bot, target) {
    const { pos } = target;
    const waterBuckets = () => bot.inventory.items().filter((it) => it.name === 'water_bucket').reduce((n, it) => n + it.count, 0);
    if (waterBuckets() === 0) return { ok: false, reason: '身上沒有水桶' };
    const supports = supportsFor(bot, pos);
    if (supports.length === 0) return { ok: false, reason: '旁邊沒有實心方塊可以點（水桶不能隔空倒）' };
    const before = bot.blockAt(pos);
    if (!isFillable(before)) return { ok: false, reason: `那格現在是 ${before ? before.name : '沒載入'}，倒不進去` };
    const eye = bot.entity.position.offset(0, EYE_HEIGHT, 0);
    let chosen = null;
    let blocked = null;
    for (const support of supports) {
        for (const aim of aimPoints(pos, support.offset)) {
            const sight = sightTo(bot, eye, aim, support);
            if (sight.clear) {
                chosen = { support, aim };
                break;
            }
            if (!blocked) blocked = `點 ${support.block.name} ${support.block.position}：${sight.text}`;
        }
        if (chosen) break;
    }
    if (!chosen) return { ok: false, reason: `從這裡倒會倒錯地方，先不倒（${blocked}）` };
    const count = waterBuckets();
    try {
        if (!(await holdItem(bot, 'water_bucket'))) return { ok: false, reason: '水桶換不到手上（伺服器一直退回）' };
        await bot.lookAt(chosen.aim, true);
        if (typeof bot.once === 'function') {
            for (let i = 0; i < WATER_CONFIG.lookTicks; i++) await new Promise((resolve) => bot.once('physicsTick', resolve));
        }
        await bot.activateItem();
        if (typeof bot.deactivateItem === 'function') bot.deactivateItem();
    } catch (err) {
        if (isSource(bot.blockAt(pos))) return { ok: true, method: 'bucket' };
        return { ok: false, reason: `倒不下去：${errorMessage(err)}` };
    }
    if (await waitForCondition(() => isSource(bot.blockAt(pos)), WATER_CONFIG.placeWaitMs)) return { ok: true, method: 'bucket' };
    const now = bot.blockAt(pos);
    const where = `點 ${chosen.support.block.name} ${chosen.support.block.position}，眼睛到那一面 ${eye.distanceTo(chosen.aim).toFixed(1)} 格`;
    if (waterBuckets() < count) {
        return { ok: false, misplaced: true, reason: `水倒出去了但那格是 ${now ? now.name : '沒載入'}，不是藍圖的水源（${where}；水可能倒到別格）` };
    }
    return { ok: false, reason: `倒了沒反應，那格是 ${now ? now.name : '沒載入'}（${where}）` };
}

const isBucket = (it) => it.name === 'bucket';
const bucketCount = (bot) => bot.inventory.items().filter(isBucket).reduce((n, it) => n + it.count, 0);

/** 基地倉儲區（告示牌「倉儲區」的箱子）只放空桶，一個滿了換下一個。回傳放了幾個。 */
async function bucketsToBaseStorage(bot, isActive) {
    const { findSignChests, runChestTransaction } = require('../mining/signChest');
    const before = bucketCount(bot);
    for (const chest of findSignChests(bot, config.STORAGE_SIGN_KEYWORD)) {
        if (!isActive() || bucketCount(bot) === 0) break;
        await runChestTransaction(bot, chest, {
            label: '空桶放進倉儲區',
            isCancelled: () => !isActive(),
            isDone: () => bucketCount(bot) === 0,
            work: async (window) => {
                const item = bot.inventory.items().find(isBucket);
                if (item) await window.deposit(item.type, null, bucketCount(bot));
                return undefined;
            }
        });
    }
    return before - bucketCount(bot);
}

async function warp(bot, command, isActive) {
    if (!command) return false;
    const start = bot.entity.position.clone();
    bot.chat(command);
    await waitForCondition(() => bot.entity.position.distanceTo(start) > 16, WATER_CONFIG.warpWaitMs, () => !isActive());
    await sleep(WATER_CONFIG.loadWaitMs); // 等區塊載入
    return bot.entity.position.distanceTo(start) > 16;
}

/**
 * 蓋完水源後把空桶送回去：地下倉儲佇列區 → 暫存區 → 基地倉儲區 → 傳送去丟雜物的地方丟掉。每一步都記 LOG，最後私訊結果。
 * @returns {Promise<{total: number, steps: string[]}>}
 */
async function returnEmptyBuckets(bot, isActive, reply = () => { }) {
    const total = bucketCount(bot);
    if (total === 0) return { total, steps: [] };
    const steps = [];
    const log = (text) => {
        steps.push(text);
        console.log(`🪣 [建築][空桶] ${text}`);
    };
    log(`身上 ${total} 個空桶，送回倉儲`);
    try {
        const sort = require('../sort/sortItems');
        const result = await sort.putIntoQueue(bot, isActive, isBucket, '空桶');
        if (result.queue > 0) log(`放進地下倉儲佇列區 ${result.queue} 個`);
        if (result.stash > 0) log(`佇列區放不下，放進暫存區 ${result.stash} 個`);
        if (!result.ok && result.reason) log(`地下倉儲沒放完：${result.reason}`);
    } catch (err) {
        log(`地下倉儲出錯：${errorMessage(err)}`);
    }
    if (isActive() && bucketCount(bot) > 0) {
        if (await warp(bot, config.WARP_BASE_COMMAND, isActive)) {
            try {
                const put = await bucketsToBaseStorage(bot, isActive);
                log(put > 0 ? `放進基地倉儲區 ${put} 個` : '基地倉儲區放不下（或找不到「倉儲區」箱子）');
            } catch (err) {
                log(`基地倉儲區出錯：${errorMessage(err)}`);
            }
        } else {
            log(`回基地（${config.WARP_BASE_COMMAND || '沒設定 WARP_BASE_COMMAND'}）沒傳送到，跳過基地倉儲區`);
        }
    }
    const left = bucketCount(bot);
    if (isActive() && left > 0) {
        const tossWarp = config.TOSS_WARP_COMMAND || config.WARP_BASE_COMMAND;
        if (!(await warp(bot, tossWarp, isActive))) log(`${tossWarp || '丟雜物的地方'} 好像沒傳送到，就在原地丟`);
        for (const item of bot.inventory.items().filter(isBucket)) {
            try {
                await bot.tossStack(item);
            } catch (err) {
                log(`丟空桶失敗：${errorMessage(err)}`);
            }
        }
        log(`倉儲都放不下，在 ${tossWarp || '原地'} 丟掉 ${left - bucketCount(bot)} 個`);
    }
    const stillLeft = bucketCount(bot);
    if (stillLeft > 0) log(`還有 ${stillLeft} 個留在身上${isActive() ? '' : '（停止了）'}`);
    reply(`🪣 空桶：${steps.slice(1).join('；') || '沒處理'}`);
    return { total, steps };
}

module.exports = { WATER, WATER_CONFIG, isSource, surveyWater, describeWaterSurvey, placeWater, supportFor, aimPoints, sightTo, returnEmptyBuckets, bucketCount };
