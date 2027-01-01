// 形狀會變的方塊：樓梯、半磚、柵欄、玻璃片、牆、門、地板門、柵欄門、燈籠、鎖鏈、木桶、樹葉、草地（blockNames.js 的 shapedKind）。
//
// 一律先隔空放（點那一格本身），狀態由原版的規則決定：
//   上半／下半（樓梯、半磚、地板門）：點底面 → 上半，點頂面 → 下半
//   方向：樓梯、門、柵欄門 = 玩家面向；地板門 = 玩家面向的反方向；木桶 = 視線（含上下）的反方向
//   門軸左右：點那一格靠哪一邊（兩側牆壁不對稱時遊戲自己決定，BOT 控制不了）
//   燈籠吊著或放著：抬頭看 → 吊著，低頭看 → 放著
//   雙層半磚：同一格放兩次
// 樓梯轉角、柵欄和玻璃片的連接是遊戲照旁邊的方塊自己算的，不比對（旁邊還沒蓋時本來就不一樣）。
// 隔空放沒反應時，蹲著點旁邊的方塊。方向放錯 BOT 不拆，列給主人；只是沒打開的門、地板門、柵欄門會右鍵打開。
const { Vec3 } = require('vec3');
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { shapedKind, countsAsBuilt } = require('./blockNames');
const { withSneak } = require('./attachedBlock');
const { waitForCondition, errorMessage } = require('../core/utils');
const { holdItem } = require('./holdItem');

const SHAPED_CONFIG = {
    placeWaitMs: 1500, // 放了之後等伺服器回報
    lookTicks: 2       // 轉向後等幾個 tick，確定面向已經送給伺服器再放
};

const UP = new Vec3(0, 1, 0);
const DOWN = new Vec3(0, -1, 0);
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const AXIS_FACE = { y: UP, x: new Vec3(1, 0, 0), z: new Vec3(0, 0, 1) };
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
// mineflayer 的 yaw：面向北（-z）是 0，西 π/2，南 π，東 -π/2；pitch 正的是抬頭
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };
const LOOK_UP = 1.5;
// 面向某方向時的右手邊（門軸在右邊要點這一側）
const RIGHT_HAND = { north: new Vec3(1, 0, 0), east: new Vec3(0, 0, 1), south: new Vec3(-1, 0, 0), west: new Vec3(0, 0, -1) };

// 放好後要跟藍圖一樣的狀態
const STATE_KEYS = {
    stairs: ['facing', 'half'], slab: ['type'], door: ['facing', 'hinge', 'open'], trapdoor: ['facing', 'half', 'open'],
    gate: ['facing', 'open'], lantern: ['hanging'], barrel: ['facing'], chain: ['axis'], plain: []
};
const OPENABLE = new Set(['door', 'trapdoor', 'gate']);

/**
 * 隔空放這格要點哪一面、點哪裡、面向哪邊。
 * @returns {{face: Vec3, delta: Vec3, look: string|null, pitch: number}}
 */
function placementFor(target) {
    const props = target.props || {};
    const plan = { face: UP, delta: new Vec3(0.5, 0.5, 0.5), look: null, pitch: 0 };
    switch (shapedKind(target.name)) {
        case 'stairs':
            return { ...plan, face: props.half === 'top' ? DOWN : UP, look: props.facing };
        case 'slab':
            return { ...plan, face: props.type === 'top' ? DOWN : UP };
        case 'trapdoor':
            return { ...plan, face: props.half === 'top' ? DOWN : UP, look: OPPOSITE[props.facing] };
        case 'gate':
            return { ...plan, look: props.facing };
        case 'door': {
            const side = RIGHT_HAND[props.facing];
            return side ? { ...plan, look: props.facing, delta: plan.delta.plus(side.scaled(props.hinge === 'right' ? 0.3 : -0.3)) } : plan;
        }
        case 'lantern':
            return { ...plan, look: 'north', pitch: props.hanging === 'true' ? LOOK_UP : -LOOK_UP };
        case 'barrel': {
            const look = OPPOSITE[props.facing];
            if (look === 'up' || look === 'down') return { ...plan, look: 'north', pitch: look === 'up' ? LOOK_UP : -LOOK_UP };
            return { ...plan, look: look || null };
        }
        case 'chain':
            return { ...plan, face: AXIS_FACE[props.axis] || UP };
        default:
            return plan;
    }
}

/** 現場方塊跟藍圖不一樣的狀態；都對回傳 []。 */
function shapedDifferences(block, target) {
    const now = worldProps(block);
    const want = target.props || {};
    return (STATE_KEYS[shapedKind(target.name)] || [])
        .filter((key) => want[key] !== undefined && now[key] !== undefined && now[key] !== String(want[key]))
        .map((key) => ({ key, now: now[key], want: want[key] }));
}

/** 門的上半跟著下半一起出現，不用另外放。 */
function isDoorTop(target) {
    return shapedKind(target.name) === 'door' && Boolean(target.props) && target.props.half === 'upper';
}

/** 要靠著上面或下面的（燈籠、門），那格蓋了沒；其他的不用靠。 */
function hasShapedSupport(bot, target) {
    const kind = shapedKind(target.name);
    if (kind !== 'lantern' && kind !== 'door') return true;
    const hanging = kind === 'lantern' && target.props.hanging === 'true';
    const block = bot.blockAt(target.pos.plus(hanging ? UP : DOWN));
    return Boolean(block) && block.boundingBox === 'block' && !AIR_NAMES.has(block.name);
}

/** 只差打開（鐵的要紅石，右鍵打不開）。 */
function onlyNeedsToggle(target, diffs) {
    return OPENABLE.has(shapedKind(target.name)) && !target.name.startsWith('iron_') && diffs.length === 1 && diffs[0].key === 'open';
}

/**
 * 藍圖裡所有 name 方塊在現場的狀況。
 *   ok：方塊和狀態都對；toggle：只差右鍵打開（關上）；wrongState：方向不對（BOT 不拆）
 *   placeable：可以放（包含雙層半磚已經有一層的）；noBase：靠著的方塊還沒蓋
 *   blocked：現場有別的方塊（BOT 不拆）；unloaded：區塊沒載入
 */
function surveyShaped(bot, bp, name) {
    const result = { name, total: 0, ok: [], toggle: [], wrongState: [], placeable: [], noBase: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== name || isDoorTop(target)) continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) {
            result.unloaded.push(target);
        } else if (block.name === name) {
            const diffs = shapedDifferences(block, target);
            if (diffs.length === 0) result.ok.push(target);
            else if (diffs[0].key === 'type' && diffs[0].want === 'double') result.placeable.push(target);
            else if (onlyNeedsToggle(target, diffs)) result.toggle.push(target);
            else result.wrongState.push({ ...target, diffs });
        } else if (countsAsBuilt(name, block.name)) {
            result.ok.push(target);
        } else if (!AIR_NAMES.has(block.name)) {
            result.blocked.push({ ...target, current: block.name });
        } else {
            (hasShapedSupport(bot, target) ? result.placeable : result.noBase).push(target);
        }
    }
    return result;
}

function describeShapedSurvey(s, label) {
    return `${label} ${s.total} 個：已經對了 ${s.ok.length}、要開關 ${s.toggle.length}、方向／形狀不對 ${s.wrongState.length}、可以放 ${s.placeable.length}、`
        + `靠著的方塊還沒蓋 ${s.noBase.length}、被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

/**
 * 隔空放沒反應時可以點的旁邊方塊：點了會放出一樣的狀態才列。
 * 半磚不點別的半磚（同一種會疊成雙層）；地板門、木桶、燈籠、鎖鏈、門有方向限制，只點狀態不會變的那幾面。
 * @returns {{ref: object, face: Vec3, delta: Vec3}[]}
 */
function neighbourClicks(bot, target, plan) {
    const kind = shapedKind(target.name);
    const usable = (offset) => {
        const block = bot.blockAt(target.pos.plus(offset));
        return block && block.boundingBox === 'block' && !AIR_NAMES.has(block.name) && !(kind === 'slab' && block.name.endsWith('_slab')) ? block : null;
    };
    const clicks = [];
    const add = (offset, y) => {
        const ref = usable(offset);
        if (!ref) return;
        const face = offset.scaled(-1);
        const delta = new Vec3(0.5 + face.x * 0.5, y, 0.5 + face.z * 0.5);
        clicks.push({ ref, face, delta: kind === 'door' ? new Vec3(plan.delta.x, y, plan.delta.z) : delta });
    };
    if (kind === 'lantern') {
        if (target.props.hanging === 'true') add(UP, 0);
        else add(DOWN, 1);
    } else if (kind === 'chain') {
        add(plan.face.scaled(-1), 0.5 + plan.face.y * 0.5);
        add(plan.face, 0.5 - plan.face.y * 0.5);
    } else {
        const top = plan.face === DOWN;
        if (top) add(UP, 0);
        else add(DOWN, 1);
        if (kind === 'stairs' || kind === 'slab') SIDES.forEach((side) => add(side, top ? 0.75 : 0.25));
        else if (kind === 'plain' || kind === 'gate') {
            add(UP, 0);
            SIDES.forEach((side) => add(side, 0.5));
        }
    }
    return clicks;
}

async function waitTicks(bot, count) {
    for (let i = 0; i < count; i++) await new Promise((resolve) => bot.once('physicsTick', resolve));
}

/**
 * 在 target.pos 放 target.name：轉向 → 隔空放 → 沒反應改蹲著點旁邊的方塊。雙層半磚會放到兩層。
 * @returns {Promise<{ok: boolean, method?: 'air'|'neighbour', reason?: string}>}
 */
async function placeShaped(bot, target) {
    const { pos, name } = target;
    const plan = placementFor(target);
    const wantsDouble = shapedKind(name) === 'slab' && target.props.type === 'double';
    const current = () => {
        const block = bot.blockAt(pos);
        return block && block.name === name ? block : null;
    };
    const isDouble = () => Boolean(current()) && worldProps(current()).type === 'double';
    const click = async (ref, face, delta) => {
        const item = bot.inventory.items().find((it) => it.name === name);
        if (!item) throw new Error(`身上沒有 ${name}`);
        if (!(await holdItem(bot, name))) throw new Error(`${name} 換不到手上（伺服器一直退回）`);
        if (plan.look) {
            await bot.look(YAW[plan.look], plan.pitch, true);
            await waitTicks(bot, SHAPED_CONFIG.lookTicks);
        }
        // 不讓 mineflayer 自己轉頭看方塊，面向才不會被改掉
        await bot._genericPlace(ref, face, { swingArm: 'right', delta, forceLook: 'ignore' });
    };
    const placed = () => Boolean(current());
    let method = 'air';
    try {
        if (!placed()) {
            await click(bot.blockAt(pos), plan.face, plan.delta);
            if (!await waitForCondition(placed, SHAPED_CONFIG.placeWaitMs)) {
                console.log(`⚠️ [建築] ${pos} 隔空放 ${name} 沒反應，改點旁邊的方塊`);
                method = 'neighbour';
                for (const { ref, face, delta } of neighbourClicks(bot, target, plan)) {
                    await withSneak(bot, () => click(ref, face, delta));
                    if (await waitForCondition(placed, SHAPED_CONFIG.placeWaitMs)) break;
                }
                if (!placed()) return { ok: false, reason: '隔空放沒反應，點旁邊的方塊也不行' };
            }
        }
        if (wantsDouble && !isDouble()) {
            // 已經有一層：下半磚點頂面、上半磚點底面，就會補成雙層
            const half = worldProps(current()).type;
            await click(current(), half === 'top' ? DOWN : UP, new Vec3(0.5, 0.5, 0.5));
            if (!await waitForCondition(isDouble, SHAPED_CONFIG.placeWaitMs)) return { ok: false, reason: '半磚第二層放不上去' };
        }
        return { ok: true, method };
    } catch (err) {
        if (placed() && (!wantsDouble || isDouble())) return { ok: true, method };
        return { ok: false, reason: `放不下去：${errorMessage(err)}` };
    }
}

/** 只差打開（關上）的門、地板門、柵欄門：右鍵一下。 */
async function toggleOpen(bot, target) {
    const matches = () => {
        const block = bot.blockAt(target.pos);
        return Boolean(block) && block.name === target.name && worldProps(block).open === String(target.props.open);
    };
    if (matches()) return { ok: true };
    try {
        await bot.activateBlock(bot.blockAt(target.pos));
    } catch (err) {
        return { ok: false, reason: `右鍵失敗：${errorMessage(err)}` };
    }
    return await waitForCondition(matches, SHAPED_CONFIG.placeWaitMs) ? { ok: true } : { ok: false, reason: '右鍵了但沒有打開／關上' };
}

/** 現場這格只差右鍵打開（關上）。 */
function needsToggle(bot, target) {
    const block = bot.blockAt(target.pos);
    return Boolean(block) && block.name === target.name && onlyNeedsToggle(target, shapedDifferences(block, target));
}

/** 放好後檢查狀態；對的回傳空字串。 */
function describeShapedProblem(bot, target) {
    const block = bot.blockAt(target.pos);
    if (!block || block.name !== target.name) return '';
    const diffs = shapedDifferences(block, target);
    return diffs.length === 0 ? '' : `（⚠️ ${diffs.map((d) => `${d.key} 是 ${d.now}，要 ${d.want}`).join('、')}）`;
}

module.exports = {
    SHAPED_CONFIG, placementFor, neighbourClicks, shapedDifferences, isDoorTop, surveyShaped, describeShapedSurvey,
    placeShaped, toggleOpen, needsToggle, describeShapedProblem
};
