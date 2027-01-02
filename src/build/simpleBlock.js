// 簡單方塊（石頭、玻璃、沙子…）：現場比對、放下去。
// 有軸向的（乾草捆、原木）放的時候點的那一面決定方向：點上下面是直的（y），點東西面是 x，點南北面是 z。
// 光源：放下去是物品的亮度（預設 15），跟藍圖不一樣就手拿光源右鍵它調（每按一下 -1，0 再按回到 15；主人 1/2 在遊戲裡實測），跟調音階盒一樣。
const { Vec3 } = require('vec3');
const { AIR_NAMES } = require('./placement');
const { isGravityBlock } = require('./blockNames');
const { worldProps } = require('./survey');
const { waitForCondition, errorMessage } = require('../core/utils');
const { withSneak } = require('./attachedBlock');
const { holdItem, placedInstead } = require('./holdItem');

const SIMPLE_CONFIG = {
    placeWaitMs: 1500,     // 放了之後等伺服器回報那格變成目標方塊
    lightClickGapMs: 150,  // 調光源亮度每按一下之間等多久
    lightVerifyMs: 1500,   // 按完等伺服器回報亮度
    lightAttempts: 2       // 亮度不對重算再按幾輪
};

/** 現場光源的亮度（字串）；那格不是光源回傳 undefined。 */
function lightLevel(bot, pos) {
    const block = bot.blockAt(pos);
    if (!block || block.name !== 'light') return undefined;
    const level = worldProps(block).level;
    return level === undefined ? '15' : String(level);
}

/** 光源要按幾下才會從 now 變成 want（每按一下 -1，0 之後回到 15）。 */
function lightClicks(now, want) {
    return ((Number(now) - Number(want)) % 16 + 16) % 16;
}

/** 這格光源亮度跟藍圖不一樣（藍圖沒寫亮度的不管）。 */
function lightNeedsTune(bot, target) {
    if (target.name !== 'light' || !target.props || target.props.level === undefined) return false;
    const now = lightLevel(bot, target.pos);
    return now !== undefined && now !== String(target.props.level);
}

/**
 * 把 pos 的光源調到 want 亮度：手拿光源右鍵它，按完讀伺服器回報的亮度，不對就重算再按。
 * @returns {Promise<{ok: boolean, clicks: number, reason?: string}>}
 */
async function setLightLevel(bot, pos, want, isActive = () => true) {
    let total = 0;
    if (!bot.inventory.items().some((it) => it.name === 'light')) return { ok: false, clicks: 0, reason: '身上沒有光源，調不了亮度' };
    if (!(await holdItem(bot, 'light'))) return { ok: false, clicks: 0, reason: '光源換不到手上（伺服器一直退回），調不了亮度' };
    for (let attempt = 1; attempt <= SIMPLE_CONFIG.lightAttempts; attempt++) {
        const now = lightLevel(bot, pos);
        if (now === undefined) return { ok: false, clicks: total, reason: '那格沒有光源' };
        const clicks = lightClicks(now, want);
        if (clicks === 0) return { ok: true, clicks: total };
        for (let i = 0; i < clicks; i++) {
            if (!isActive()) return { ok: false, clicks: total, reason: '已停止' };
            await bot.activateBlock(bot.blockAt(pos), FACE_FOR_AXIS.y);
            total += 1;
            await new Promise((resolve) => setTimeout(resolve, SIMPLE_CONFIG.lightClickGapMs));
        }
        await waitForCondition(() => lightLevel(bot, pos) === String(want), SIMPLE_CONFIG.lightVerifyMs, () => !isActive());
    }
    const final = lightLevel(bot, pos);
    return final === String(want)
        ? { ok: true, clicks: total }
        : { ok: false, clicks: total, reason: `調了 ${SIMPLE_CONFIG.lightAttempts} 輪，亮度是 ${final === undefined ? '?' : final}，要 ${want}` };
}

const FACE_FOR_AXIS = { y: new Vec3(0, 1, 0), x: new Vec3(1, 0, 0), z: new Vec3(0, 0, 1) };
const NEIGHBOURS = [
    new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)
];

/** 底下撐得住會掉的方塊（實心方塊，不是空氣、水、草之類）。 */
function hasSupportBelow(bot, pos) {
    const below = bot.blockAt(pos.offset(0, -1, 0));
    return Boolean(below) && below.boundingBox === 'block';
}

/**
 * 藍圖裡所有 name 方塊在現場的狀況。
 *   ok：已經是這個方塊
 *   placeable：現場是空氣，可以放（底下有東西）
 *   floating：現場是空氣，底下也是空氣，可以懸空放（會掉的方塊不算在這）
 *   unsupported：會掉的方塊（沙子），底下還沒蓋，放了會掉下去
 *   blocked：現場有別的方塊（BOT 不拆）
 *   unloaded：區塊沒載入
 */
function surveySimpleBlocks(bot, bp, name) {
    const result = { name, total: 0, ok: [], retune: [], placeable: [], floating: [], unsupported: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== name) continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) {
            result.unloaded.push(target);
        } else if (block.name === name) {
            (lightNeedsTune(bot, target) ? result.retune : result.ok).push(target);
        } else if (!AIR_NAMES.has(block.name)) {
            result.blocked.push({ ...target, current: block.name });
        } else if (isGravityBlock(name) && !hasSupportBelow(bot, target.pos)) {
            result.unsupported.push(target);
        } else {
            const below = bot.blockAt(target.pos.offset(0, -1, 0));
            (below && AIR_NAMES.has(below.name) ? result.floating : result.placeable).push(target);
        }
    }
    return result;
}

function describeSimpleSurvey(s, label) {
    return `${label} ${s.total} 個：已經有 ${s.ok.length}、${s.retune.length > 0 ? `要調亮度 ${s.retune.length}、` : ''}可以放 ${s.placeable.length}、懸空 ${s.floating.length}、`
        + `底下沒撐住（會掉）${s.unsupported.length}、被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

/**
 * 在 target.pos 放 target.name：先隔空放（點那一格本身），不行再找旁邊的方塊點。
 * @returns {Promise<{ok: boolean, method?: 'air'|'neighbour', reason?: string}>}
 */
async function placeSimpleBlock(bot, target) {
    const { pos, name } = target;
    const isPlaced = () => {
        const block = bot.blockAt(pos);
        return Boolean(block) && block.name === name;
    };
    const item = bot.inventory.items().find((it) => it.name === name);
    if (!item) return { ok: false, reason: `身上沒有 ${name}` };
    const face = FACE_FOR_AXIS[target.props.axis] || FACE_FOR_AXIS.y;
    try {
        if (!(await holdItem(bot, name))) return { ok: false, reason: `${name} 換不到手上（伺服器一直退回）` };
        await bot._genericPlace(bot.blockAt(pos), face, { swingArm: 'right', delta: new Vec3(0.5, 0.5, 0.5) });
        if (await waitForCondition(isPlaced, SIMPLE_CONFIG.placeWaitMs)) return { ok: true, method: 'air' };
        console.log(`⚠️ [建築] ${pos} 隔空放 ${name} 沒反應，改點旁邊的方塊`);

        // 旁邊找一個實心方塊點它朝向這格的那一面（有軸向的方塊這樣放方向不一定對，回報會標出來）；
        // 蹲著點：旁邊是音階盒、箱子的話，不蹲會變成調音／開箱
        for (const offset of NEIGHBOURS) {
            const ref = bot.blockAt(pos.plus(offset));
            if (!ref || ref.boundingBox !== 'block') continue;
            await withSneak(bot, () => bot.placeBlock(ref, offset.scaled(-1)));
            if (isPlaced()) return { ok: true, method: 'neighbour' };
        }
    } catch (err) {
        if (isPlaced()) return { ok: true, method: 'neighbour' };
        return { ok: false, reason: `放不下去：${errorMessage(err)}` };
    }
    return isPlaced() ? { ok: true, method: 'neighbour' } : { ok: false, reason: `隔空放沒反應，旁邊也沒有方塊可以點${placedInstead(bot, pos, name, AIR_NAMES)}` };
}

/** 放好後檢查方向（只有有軸向的方塊要看）、光源的亮度（看物品，BOT 調不了）；對的回傳空字串。 */
function describeStateProblem(bot, target) {
    if (target.name === 'light' && target.props.level !== undefined) {
        const block = bot.blockAt(target.pos);
        const level = block ? worldProps(block).level : undefined;
        return level === undefined || String(level) === String(target.props.level) ? '' : `（⚠️ 亮度是 ${level}，要 ${target.props.level}，沒調好）`;
    }
    if (!target.props.axis) return '';
    const block = bot.blockAt(target.pos);
    const axis = block ? worldProps(block).axis : undefined;
    return axis === target.props.axis ? '' : `（⚠️ 方向是 ${axis}，要 ${target.props.axis}）`;
}

module.exports = { SIMPLE_CONFIG, surveySimpleBlocks, describeSimpleSurvey, placeSimpleBlock, describeStateProblem, hasSupportBelow, lightClicks, lightNeedsTune, setLightLevel };
