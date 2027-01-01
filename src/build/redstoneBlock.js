// 紅石粉、中繼器：現場比對、放下去（中繼器要轉對方向、調延遲）。
//
// 兩種都要放在「頂面撐得住」的方塊上面（底下是空氣就放不了，等底下蓋好的下一輪再放）。
// 紅石粉：連線方向（north/east…）和電量是遊戲自己算的，只比對有沒有紅石粉。
// 中繼器：方向由放的時候 BOT 面向哪邊決定（原版：狀態的 facing = 玩家面向的反方向，訊號往玩家面向那邊送），
//         所以放之前先轉向；延遲 1~4，右鍵一次 +1，4 再按回到 1。locked、powered 是遊戲自己算的，不比。
// 比較器：方向跟中繼器一樣；模式 compare／subtract，右鍵一次切換。powered 是遊戲自己算的，不比。
// 隔空放不行時改點底下方塊的頂面，這時蹲著點（底下是音階盒的話，不蹲會變成調音）。
const { Vec3 } = require('vec3');
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { sleep, waitForCondition, errorMessage } = require('../core/utils');
const { withSneak } = require('./attachedBlock');
const { holdItem } = require('./holdItem');

const REDSTONE_CONFIG = {
    placeWaitMs: 1500,     // 放了之後等伺服器回報那格變成目標方塊
    clickGapMs: 150,       // 調延遲每次右鍵之間等一下
    verifyTimeoutMs: 2500, // 按完後等伺服器回報延遲
    tuneAttempts: 3,
    lookTicks: 2           // 轉向後等幾個 tick，確定面向已經送給伺服器再放
};

// 方塊 → 拿在手上的物品名稱
const REDSTONE_ITEMS = { redstone_wire: 'redstone', repeater: 'repeater', comparator: 'comparator' };
// 有方向的（放之前要轉向）
const DIODES = new Set(['repeater', 'comparator']);

const UP = new Vec3(0, 1, 0);
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
// mineflayer 的 yaw：面向北（-z）是 0，西 π/2，南 π，東 -π/2
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };
const DELAY_STEPS = 4;

/** 從 current 調到 target 延遲要右鍵幾次（1→2→3→4→1）。 */
function delayClicks(current, target) {
    return ((Number(target) - Number(current)) % DELAY_STEPS + DELAY_STEPS) % DELAY_STEPS;
}

/** 要放出 facing 這個方向的中繼器／比較器，BOT 要面向的方向。 */
function lookDirectionFor(facing) {
    return OPPOSITE[facing];
}

/** pos 底下那格頂面撐得住紅石粉、中繼器（實心的完整方塊）。 */
function hasSturdyBase(bot, pos) {
    const below = bot.blockAt(pos.offset(0, -1, 0));
    return Boolean(below) && below.boundingBox === 'block' && !AIR_NAMES.has(below.name);
}

function readState(bot, pos, name) {
    const block = bot.blockAt(pos);
    return block && block.name === name ? worldProps(block) : null;
}

/**
 * 藍圖裡所有 name（redstone_wire 或 repeater）在現場的狀況。
 *   ok：已經對了（中繼器要方向、延遲都對；比較器要方向、模式都對）
 *   retune：方向對、中繼器延遲或比較器模式不對（右鍵調）
 *   wrongFacing：中繼器／比較器方向不對（BOT 不拆，列給主人）
 *   placeable：現場是空氣、底下撐得住，可以放
 *   noBase：現場是空氣，底下還沒蓋或撐不住（等底下蓋好）
 *   blocked：現場有別的方塊（BOT 不拆）
 *   unloaded：區塊沒載入
 */
function surveyRedstone(bot, bp, name) {
    const result = { name, total: 0, ok: [], retune: [], wrongFacing: [], placeable: [], noBase: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== name) continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) {
            result.unloaded.push(target);
        } else if (block.name === name) {
            if (!DIODES.has(name)) {
                result.ok.push(target);
                continue;
            }
            const now = worldProps(block);
            const setting = name === 'repeater' ? 'delay' : 'mode';
            if (now.facing !== target.props.facing) result.wrongFacing.push({ ...target, current: now.facing });
            else if (target.props[setting] !== undefined && now[setting] !== target.props[setting]) result.retune.push({ ...target, current: now[setting] });
            else result.ok.push(target);
        } else if (!AIR_NAMES.has(block.name)) {
            result.blocked.push({ ...target, current: block.name });
        } else if (!hasSturdyBase(bot, target.pos)) {
            result.noBase.push(target);
        } else {
            result.placeable.push(target);
        }
    }
    return result;
}

function describeRedstoneSurvey(s, label) {
    const repeaterText = s.name === 'repeater' ? `要調延遲 ${s.retune.length}、方向不對 ${s.wrongFacing.length}、`
        : s.name === 'comparator' ? `要切模式 ${s.retune.length}、方向不對 ${s.wrongFacing.length}、` : '';
    return `${label} ${s.total} 個：已經對了 ${s.ok.length}、${repeaterText}可以放 ${s.placeable.length}、`
        + `底下還沒蓋 ${s.noBase.length}、被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

/** 轉向 direction（水平），等面向送給伺服器。 */
async function faceDirection(bot, direction) {
    await bot.look(YAW[direction], -0.5, true);
    for (let i = 0; i < REDSTONE_CONFIG.lookTicks; i++) await new Promise((resolve) => bot.once('physicsTick', resolve));
}

/**
 * 在 target.pos 放紅石粉、中繼器或比較器：有方向的先轉向；先隔空放（點那一格本身的頂面），不行再蹲著點底下方塊的頂面。
 * 放的時候不讓 mineflayer 自己轉頭看方塊（forceLook: 'ignore'），面向才不會被改掉。
 * @returns {Promise<{ok: boolean, method?: 'air'|'base', reason?: string}>}
 */
async function placeRedstone(bot, target) {
    const { pos, name } = target;
    const itemName = REDSTONE_ITEMS[name];
    const isPlaced = () => Boolean(readState(bot, pos, name));
    const item = bot.inventory.items().find((it) => it.name === itemName);
    if (!item) return { ok: false, reason: `身上沒有 ${itemName}` };
    try {
        if (!(await holdItem(bot, itemName))) return { ok: false, reason: `${itemName} 換不到手上（伺服器一直退回）` };
        if (DIODES.has(name)) await faceDirection(bot, lookDirectionFor(target.props.facing));
        await bot._genericPlace(bot.blockAt(pos), UP, { swingArm: 'right', delta: new Vec3(0.5, 0.5, 0.5), forceLook: 'ignore' });
        if (await waitForCondition(isPlaced, REDSTONE_CONFIG.placeWaitMs)) return { ok: true, method: 'air' };
        console.log(`⚠️ [建築] ${pos} 隔空放 ${name} 沒反應，改點底下方塊的頂面`);
        await withSneak(bot, () => bot._genericPlace(bot.blockAt(pos.offset(0, -1, 0)), UP, { swingArm: 'right', delta: new Vec3(0.5, 1, 0.5), forceLook: 'ignore' }));
        if (await waitForCondition(isPlaced, REDSTONE_CONFIG.placeWaitMs)) return { ok: true, method: 'base' };
    } catch (err) {
        if (isPlaced()) return { ok: true, method: 'base' };
        return { ok: false, reason: `放不下去：${errorMessage(err)}` };
    }
    return { ok: false, reason: '隔空放、點底下都沒反應（底下撐不住？）' };
}

/**
 * 把 pos 的中繼器調到 target 延遲。按完會讀伺服器回報的實際延遲，不對就重算再按。
 * @returns {Promise<{ok: boolean, clicks: number, reason?: string}>}
 */
async function setRepeaterDelay(bot, pos, target, isActive) {
    let total = 0;
    for (let attempt = 1; attempt <= REDSTONE_CONFIG.tuneAttempts; attempt++) {
        const props = readState(bot, pos, 'repeater');
        if (!props) return { ok: false, clicks: total, reason: '那格沒有中繼器' };
        const clicks = delayClicks(props.delay, target);
        if (clicks === 0) return { ok: true, clicks: total };
        for (let i = 0; i < clicks; i++) {
            if (!isActive()) return { ok: false, clicks: total, reason: '已停止' };
            // 手上拿著中繼器右鍵中繼器是調延遲（方塊的右鍵優先），不會放方塊
            await bot.activateBlock(bot.blockAt(pos), UP);
            total += 1;
            await sleep(REDSTONE_CONFIG.clickGapMs);
        }
        await waitForCondition(() => {
            const now = readState(bot, pos, 'repeater');
            return Boolean(now) && now.delay === String(target);
        }, REDSTONE_CONFIG.verifyTimeoutMs, () => !isActive());
    }
    const final = readState(bot, pos, 'repeater');
    return final && final.delay === String(target)
        ? { ok: true, clicks: total }
        : { ok: false, clicks: total, reason: `調了 ${REDSTONE_CONFIG.tuneAttempts} 輪，延遲是 ${final ? final.delay : '?'}，要 ${target}` };
}

/**
 * 把 pos 的比較器切到 target 模式（compare／subtract）：不對就右鍵一次，等伺服器回報。
 * @returns {Promise<{ok: boolean, clicks: number, reason?: string}>}
 */
async function setComparatorMode(bot, pos, target, isActive) {
    let clicks = 0;
    for (let attempt = 1; attempt <= REDSTONE_CONFIG.tuneAttempts; attempt++) {
        const props = readState(bot, pos, 'comparator');
        if (!props) return { ok: false, clicks, reason: '那格沒有比較器' };
        if (props.mode === target) return { ok: true, clicks };
        if (!isActive()) return { ok: false, clicks, reason: '已停止' };
        await bot.activateBlock(bot.blockAt(pos), UP);
        clicks += 1;
        await waitForCondition(() => {
            const now = readState(bot, pos, 'comparator');
            return Boolean(now) && now.mode === target;
        }, REDSTONE_CONFIG.verifyTimeoutMs, () => !isActive());
    }
    const final = readState(bot, pos, 'comparator');
    return final && final.mode === target
        ? { ok: true, clicks }
        : { ok: false, clicks, reason: `按了 ${clicks} 下，模式是 ${final ? final.mode : '?'}，要 ${target}` };
}

/** 放好後檢查中繼器／比較器方向；對的回傳空字串。 */
function describeFacingProblem(bot, target) {
    if (!DIODES.has(target.name)) return '';
    const now = readState(bot, target.pos, target.name);
    return now && now.facing === target.props.facing ? '' : `（⚠️ 方向是 ${now && now.facing}，要 ${target.props.facing}）`;
}

module.exports = {
    REDSTONE_CONFIG,
    REDSTONE_ITEMS,
    surveyRedstone,
    describeRedstoneSurvey,
    placeRedstone,
    setRepeaterDelay,
    setComparatorMode,
    describeFacingProblem,
    delayClicks,
    lookDirectionFor,
    hasSturdyBase
};
