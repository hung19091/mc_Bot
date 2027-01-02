// 靠著別的方塊放的方塊：火把、鐵軌、梯子、拉桿、按鈕、箱子、熔爐…（blockNames.js 的 ATTACHED_BLOCKS）。
//
// 原版放這些方塊時，方向看「點的是哪個方塊的哪一面」和「玩家面向哪邊」：
//   floor（火把、鐵軌）：點底下方塊的頂面。鐵軌的形狀（直的、轉彎、斜坡）是遊戲照旁邊的鐵軌自己接的，BOT 控制不了，
//                        放完比對，不對的列出來給主人修
//   wall（牆上的火把、梯子）：點撐它的那個方塊朝外的那一面（facing 的反方向那格，點 facing 那面）
//   face（拉桿、按鈕）：face=wall 跟 wall 一樣；floor 點底下的頂面、ceiling 點上面的底面，這兩種的 facing = 玩家面向，所以先轉向
//   look（箱子、熔爐、雕刻南瓜）：facing = 玩家面向的反方向（正面朝向玩家），先轉向再隔空放
//   look6（活塞、黏性活塞、發射器、投擲器）：一樣正面朝向玩家，但六個方向都可以：往下看放的朝上、往上看放的朝下；
//         偵測器（same）反過來，看的那面跟玩家面向同一邊
//   crafter（合成器）：orientation = 正面_頂面。正面跟 look6 一樣；正面朝上下時，頂面看玩家水平面向
//   hopper（漏斗）：facing = 點的那一面的反方向（朝向被點的那格），點頂面、底面都是朝下；隔空放時也照「點哪一面」算
//   牆上的告示牌：跟 wall 一樣放，放好照藍圖寫字
//   wall6（通用規則：界伏盒、終界燭…）：facing 六個方向都可以，點撐它的方塊（facing 反方向那格）朝 facing 那一面
//   通用規則配到 look 的鐵砧：facing = 玩家面向順時針轉 90°（rotate: 'cw'），所以要面向 facing 逆時針轉 90° 那邊
//   standing（立著的告示牌）：點底下方塊的頂面；rotation 0～15 看玩家面向（正面朝向玩家），先轉到那個角度，放好照藍圖寫字
// 點真的方塊時一律蹲著：底下是音階盒、中繼器、箱子這種右鍵會有反應的方塊，不蹲會變成調音／開箱而不是放方塊。
// 箱子不蹲（蹲著放不會跟旁邊的箱子接成大箱子），所以用隔空放。
const { Vec3 } = require('vec3');
const { AIR_NAMES } = require('./placement');
const { worldProps } = require('./survey');
const { attachedInfo } = require('./blockNames');
const { waitForCondition, errorMessage } = require('../core/utils');
const { holdItem, placedInstead } = require('./holdItem');

const ATTACHED_CONFIG = {
    placeWaitMs: 1500, // 放了之後等伺服器回報那格變成目標方塊
    lookTicks: 2,      // 轉向、蹲下後等幾個 tick，確定已經送給伺服器再放
    // 放好後要跟藍圖一樣的狀態（沒列的像 lit、powered、waterlogged 是遊戲自己算的，不比）
    stateKeys: ['facing', 'face', 'shape', 'orientation', 'rotation'],
    signWaitMs: 500    // 告示牌放好後等一下再寫字（伺服器先開編輯畫面）
};

const DIRECTIONS = {
    north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), west: new Vec3(-1, 0, 0), east: new Vec3(1, 0, 0),
    up: new Vec3(0, 1, 0), down: new Vec3(0, -1, 0)
};
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const COUNTER_CLOCKWISE = { north: 'west', west: 'south', south: 'east', east: 'north' };
const STEEP = 1.5; // 往上／往下看的仰角（弧度，接近垂直；最接近的面向才會是上下）
// mineflayer 的 yaw：面向北（-z）是 0，西 π/2，南 π，東 -π/2
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };

/**
 * 立著的告示牌 rotation（0 = 正面朝南，每多 1 往西轉 22.5°）→ 放的時候 mineflayer 的 yaw。
 * 正面朝向玩家：rotation 0 要面向北（yaw 0）、4（朝西）要面向東（-π/2），所以 yaw = -rotation × π/8。
 */
function yawForRotation(rotation) {
    const r = ((Number(rotation) || 0) % 16 + 16) % 16;
    return r === 0 ? 0 : -r * Math.PI / 8;
}

/** 面向 dir（north…、up、down）要怎麼轉頭：水平的轉 yaw、仰角 0；上下的不轉 yaw、抬頭或低頭。 */
function lookToward(dir) {
    if (dir === 'up') return { look: null, pitch: STEEP };
    if (dir === 'down') return { look: null, pitch: -STEEP };
    return { look: dir, pitch: 0 };
}

/**
 * 這格要怎麼放：support 撐它的方塊在哪個方向、face 點那個方塊的哪一面、look 放之前面向哪邊（null 不用轉 yaw）、
 * pitch 仰角（沒寫照舊微微低頭）、air 可以隔空放（點這格本身，face 就是告訴伺服器點了哪一面）、
 * fallback 隔空放沒反應時改點哪個方塊（漏斗：點它要送進去的那格）。
 * @returns {{support: Vec3|null, face: Vec3, look: string|null, pitch?: number, air: boolean, fallback?: {support: Vec3, face: Vec3}}}
 */
function mountFor(target) {
    const info = attachedInfo(target.name);
    const props = target.props || {};
    const facing = props.facing;
    const wall = () => ({ support: DIRECTIONS[OPPOSITE[facing]], face: DIRECTIONS[facing], look: OPPOSITE[facing], air: false });
    switch (info && info.mount) {
        case 'look6':
            return { support: null, face: DIRECTIONS.up, ...lookToward(info.same ? facing : OPPOSITE[facing]), air: true };
        case 'crafter': {
            const [front, top] = String(props.orientation || 'north_up').split('_');
            // 正面朝下：抬頭看，頂面 = 水平面向的反方向；正面朝上：低頭看，頂面 = 水平面向
            if (front === 'down') return { support: null, face: DIRECTIONS.up, look: OPPOSITE[top] || null, pitch: STEEP, air: true };
            if (front === 'up') return { support: null, face: DIRECTIONS.up, look: DIRECTIONS[top] ? top : null, pitch: -STEEP, air: true };
            return { support: null, face: DIRECTIONS.up, ...lookToward(OPPOSITE[front]), air: true };
        }
        case 'hopper': {
            if (facing === 'down' || !DIRECTIONS[facing]) return { support: null, face: DIRECTIONS.up, look: null, air: true };
            // 點的面 = 從被點的那格指向漏斗（朝向的反方向）；隔空放也送這一面
            return { support: null, face: DIRECTIONS[OPPOSITE[facing]], look: null, air: true, fallback: { support: DIRECTIONS[facing], face: DIRECTIONS[OPPOSITE[facing]] } };
        }
        case 'wall':
            return wall();
        case 'face':
            if (props.face === 'wall') return wall();
            if (props.face === 'ceiling') return { support: DIRECTIONS.up, face: DIRECTIONS.down, look: facing, air: false };
            return { support: DIRECTIONS.down, face: DIRECTIONS.up, look: facing, air: false };
        case 'look':
            if (info.rotate === 'cw') return { support: null, face: DIRECTIONS.up, look: COUNTER_CLOCKWISE[facing] || null, air: true };
            if (info.rotate === 'same') return { support: null, face: DIRECTIONS.up, look: DIRECTIONS[facing] ? facing : null, air: true };
            return { support: null, face: DIRECTIONS.up, look: OPPOSITE[facing] || null, air: true };
        case 'wall6':
            if (!DIRECTIONS[facing]) return { support: DIRECTIONS.down, face: DIRECTIONS.up, look: null, air: false };
            return { support: DIRECTIONS[OPPOSITE[facing]], face: DIRECTIONS[facing], look: null, air: false };
        case 'standing':
            return { support: DIRECTIONS.down, face: DIRECTIONS.up, look: null, yaw: yawForRotation(Number(props.rotation || 0) + (info.rotationOffset || 0)), air: false };
        default: // floor
            return { support: DIRECTIONS.down, face: DIRECTIONS.up, look: null, air: false };
    }
}

/** 撐得住的方塊（實心的完整方塊）。 */
function isSturdy(block) {
    return Boolean(block) && block.boundingBox === 'block' && !AIR_NAMES.has(block.name);
}

/** 撐它的方塊在不在、撐不撐得住（隔空放的不用）。 */
function hasSupport(bot, target) {
    const mount = mountFor(target);
    if (!mount.support) return true;
    return isSturdy(bot.blockAt(target.pos.plus(mount.support)));
}

/** 現場方塊跟藍圖不一樣的狀態（方向、鐵軌形狀）；都對回傳 []。 */
function stateDifferences(block, target) {
    const now = worldProps(block);
    const want = target.props || {};
    return ATTACHED_CONFIG.stateKeys
        .filter((key) => want[key] !== undefined && now[key] !== undefined && String(now[key]) !== String(want[key]))
        .map((key) => ({ key, now: now[key], want: want[key] }));
}

/**
 * 藍圖裡所有 name 方塊在現場的狀況。
 *   ok：方塊和方向（鐵軌形狀）都對
 *   wrongState：方塊對、方向或形狀不對（BOT 不拆，列給主人）
 *   placeable：現場是空氣、撐它的方塊在，可以放
 *   noBase：現場是空氣，撐它的方塊還沒蓋或撐不住（等那格蓋好）
 *   blocked：現場有別的方塊（BOT 不拆）
 *   unloaded：區塊沒載入
 */
function surveyAttached(bot, bp, name) {
    const result = { name, total: 0, ok: [], wrongState: [], placeable: [], noBase: [], blocked: [], unloaded: [] };
    for (const target of bp.blocks.values()) {
        if (target.name !== name) continue;
        result.total += 1;
        const block = bot.blockAt(target.pos);
        if (!block) {
            result.unloaded.push(target);
        } else if (block.name === name) {
            const diffs = stateDifferences(block, target);
            (diffs.length > 0 ? result.wrongState : result.ok).push(diffs.length > 0 ? { ...target, diffs } : target);
        } else if (!AIR_NAMES.has(block.name)) {
            result.blocked.push({ ...target, current: block.name });
        } else if (!hasSupport(bot, target)) {
            result.noBase.push(target);
        } else {
            result.placeable.push(target);
        }
    }
    return result;
}

function describeAttachedSurvey(s, label) {
    return `${label} ${s.total} 個：已經對了 ${s.ok.length}、方向／形狀不對 ${s.wrongState.length}、可以放 ${s.placeable.length}、`
        + `撐它的方塊還沒蓋 ${s.noBase.length}、被別的方塊佔住 ${s.blocked.length}、沒載入 ${s.unloaded.length}`;
}

async function waitTicks(bot, count) {
    if (typeof bot.once !== 'function') return; // 測試用的假 BOT
    for (let i = 0; i < count; i++) await new Promise((resolve) => bot.once('physicsTick', resolve));
}

function setSneak(bot, on) {
    if (typeof bot.setControlState === 'function') bot.setControlState('sneak', on);
}

/** 蹲著做 fn（點音階盒、中繼器、箱子這種右鍵有反應的方塊時才會放方塊，不會調音／開箱）。 */
async function withSneak(bot, fn) {
    setSneak(bot, true);
    try {
        await waitTicks(bot, ATTACHED_CONFIG.lookTicks);
        return await fn();
    } finally {
        setSneak(bot, false);
    }
}

/**
 * 在 target.pos 放 target.name：要轉向的先轉向；點撐它的方塊（蹲著），隔空放的點這格本身。
 * 放的時候不讓 mineflayer 自己轉頭看方塊（forceLook: 'ignore'），面向才不會被改掉。
 * @returns {Promise<{ok: boolean, method?: 'air'|'support', reason?: string}>}
 */
async function placeAttached(bot, target) {
    const { pos, name } = target;
    const info = attachedInfo(name);
    const isPlaced = () => {
        const block = bot.blockAt(pos);
        return Boolean(block) && block.name === name;
    };
    const instead = () => placedInstead(bot, pos, name, AIR_NAMES);
    const item = bot.inventory.items().find((it) => it.name === info.item);
    if (!item) return { ok: false, reason: `身上沒有 ${info.item}` };
    const mount = mountFor(target);
    const support = mount.support ? bot.blockAt(pos.plus(mount.support)) : null;
    if (mount.support && !isSturdy(support)) return { ok: false, reason: `撐它的方塊（${pos.plus(mount.support)}）還沒蓋或撐不住` };
    const centerOf = (face) => new Vec3(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5);
    let sneaking = false;
    try {
        if (!(await holdItem(bot, info.item))) return { ok: false, reason: `${info.item} 換不到手上（伺服器一直退回）` };
        if (mount.look || mount.pitch !== undefined || mount.yaw !== undefined) {
            const yaw = mount.look ? YAW[mount.look] : (mount.yaw !== undefined ? mount.yaw : bot.entity.yaw);
            await bot.look(yaw, mount.pitch !== undefined ? mount.pitch : (mount.face === DIRECTIONS.down ? 0.5 : -0.5), true);
        }
        if (mount.air) {
            await waitTicks(bot, ATTACHED_CONFIG.lookTicks);
            await bot._genericPlace(bot.blockAt(pos), mount.face, { swingArm: 'right', delta: mount.face === DIRECTIONS.up ? new Vec3(0.5, 0.5, 0.5) : centerOf(mount.face), forceLook: 'ignore' });
            if (await waitForCondition(isPlaced, ATTACHED_CONFIG.placeWaitMs)) return { ok: true, method: 'air', ...(await writeSign(bot, target)) };
            if (mount.fallback) {
                // 漏斗朝側面：點它要送進去的那格朝漏斗的那一面（蹲著，那格常是箱子、漏斗）
                const into = bot.blockAt(pos.plus(mount.fallback.support));
                if (!into || AIR_NAMES.has(into.name)) return { ok: false, reason: `隔空放沒反應，${name} 要送進去的那格（${pos.plus(mount.fallback.support)}）還沒蓋${instead()}` };
                console.log(`⚠️ [建築] ${pos} 隔空放 ${name} 沒反應，改點它要送進去的 ${into.name}`);
                setSneak(bot, true);
                sneaking = true;
                await waitTicks(bot, ATTACHED_CONFIG.lookTicks);
                await bot._genericPlace(into, mount.fallback.face, { swingArm: 'right', delta: centerOf(mount.fallback.face), forceLook: 'ignore' });
                if (await waitForCondition(isPlaced, ATTACHED_CONFIG.placeWaitMs)) return { ok: true, method: 'support' };
                return { ok: false, reason: `隔空放、點 ${into.name} 都沒反應${instead()}` };
            }
            // 隔空放沒反應：蹲著點底下方塊的頂面（箱子這樣不會接成大箱子，方向一樣看面向）
            const below = bot.blockAt(pos.offset(0, -1, 0));
            if (!isSturdy(below)) return { ok: false, reason: `隔空放沒反應，底下也沒有方塊可以點${instead()}` };
            console.log(`⚠️ [建築] ${pos} 隔空放 ${name} 沒反應，改點底下方塊的頂面`);
            setSneak(bot, true);
            sneaking = true;
            await waitTicks(bot, ATTACHED_CONFIG.lookTicks);
            await bot._genericPlace(below, DIRECTIONS.up, { swingArm: 'right', delta: centerOf(DIRECTIONS.up), forceLook: 'ignore' });
            if (await waitForCondition(isPlaced, ATTACHED_CONFIG.placeWaitMs)) return { ok: true, method: 'support', ...(await writeSign(bot, target)) };
            return { ok: false, reason: `隔空放、點底下都沒反應${instead()}` };
        }
        setSneak(bot, true);
        sneaking = true;
        await waitTicks(bot, ATTACHED_CONFIG.lookTicks);
        await bot._genericPlace(support, mount.face, { swingArm: 'right', delta: centerOf(mount.face), forceLook: 'ignore' });
        if (await waitForCondition(isPlaced, ATTACHED_CONFIG.placeWaitMs)) {
            if (sneaking) setSneak(bot, false);
            sneaking = false;
            return { ok: true, method: 'support', ...(await writeSign(bot, target)) };
        }
    } catch (err) {
        if (isPlaced()) return { ok: true, method: 'support' };
        return { ok: false, reason: `放不下去：${errorMessage(err)}` };
    } finally {
        if (sneaking) setSneak(bot, false);
    }
    return { ok: false, reason: `點了撐它的方塊（${support.name}）沒反應${instead()}` };
}

/**
 * 告示牌放好後照藍圖寫字。藍圖沒字也送一次空白：伺服器放下告示牌會開編輯畫面，不送的話畫面一直開著，
 * 接著換手上的方塊會被退回（見 holdItem）。失敗不算放失敗，回傳 signProblem 給呼叫端附在說明裡。
 * @returns {Promise<{signProblem?: string}>}
 */
async function writeSign(bot, target) {
    const info = attachedInfo(target.name);
    if (!info || !info.sign || typeof bot.updateSign !== 'function') return {};
    try {
        await new Promise((resolve) => setTimeout(resolve, ATTACHED_CONFIG.signWaitMs));
        bot.updateSign(bot.blockAt(target.pos), (target.text || ['', '', '', '']).slice(0, 4).map((line) => String(line).slice(0, 45)).join('\n')); // mineflayer 一行最多 45 字，超過會丟錯誤事件
        return {};
    } catch (err) {
        return { signProblem: `字沒寫上去：${errorMessage(err)}` };
    }
}

/** 放好後檢查方向、鐵軌形狀；對的回傳空字串。 */
function describeAttachedProblem(bot, target) {
    const block = bot.blockAt(target.pos);
    if (!block || block.name !== target.name) return '';
    const diffs = stateDifferences(block, target);
    return diffs.length === 0 ? '' : `（⚠️ ${diffs.map((d) => `${d.key} 是 ${d.now}，要 ${d.want}`).join('、')}）`;
}

module.exports = {
    ATTACHED_CONFIG,
    mountFor,
    yawForRotation,
    hasSupport,
    stateDifferences,
    surveyAttached,
    describeAttachedSurvey,
    placeAttached,
    describeAttachedProblem,
    withSneak
};
