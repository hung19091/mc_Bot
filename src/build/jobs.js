// 每種方塊「列出要做的格子」和「做一格」的方法。測試模式和全部蓋共用。
const { surveyNoteBlocks, describeNoteSurvey, isAirBelow, worldProps } = require('./survey');
const { afterPlace, getWithinReach } = require('./hover');
const { placeNoteBlock, tuneNoteBlock, readNote } = require('./noteBlock');
const { surveySimpleBlocks, describeSimpleSurvey, placeSimpleBlock, describeStateProblem, lightNeedsTune, setLightLevel } = require('./simpleBlock');
const { surveyRedstone, describeRedstoneSurvey, placeRedstone, setRepeaterDelay, setComparatorMode, describeFacingProblem } = require('./redstoneBlock');
const { surveyAttached, describeAttachedSurvey, placeAttached, describeAttachedProblem } = require('./attachedBlock');
const { surveyShaped, describeShapedSurvey, placeShaped, toggleOpen, needsToggle, describeShapedProblem } = require('./shapedBlock');
const { NOTE_BLOCK, displayName, isGravityBlock, isRedstoneBlock, isAttachedBlock, shapedKind, genericInfo } = require('./blockNames');
const { pause } = require('./site');
const { WATER, surveyWater, describeWaterSurvey, placeWater } = require('./waterBlock');

/**
 * 通用規則接手的方塊（旗幟、頭顱、鐵砧…還沒實測過）：放不上或放歪都記進 LOG，之後照著補例外。
 * problem：放好後的方向問題文字（空字串是對的）。回傳原本的 result。
 */
function logGeneric(bot, target, result, problem = '') {
    const info = genericInfo(target.name);
    if (!info) return result;
    const where = `(${target.pos.x}, ${target.pos.y}, ${target.pos.z}) ${target.name}`;
    const rule = `規則 ${info.mount}${info.rotate ? `（${info.rotate}）` : ''}，藍圖狀態 ${JSON.stringify(target.props || {})}`;
    if (!result.ok) {
        const now = bot.blockAt(target.pos);
        console.log(`🧪❌ [建築][通用] ${where} 放不上：${result.reason}｜${rule}｜現場是 ${now ? now.name : '沒載入'}`);
    } else if (problem) {
        console.log(`🧪⚠️ [建築][通用] ${where} 放好了但${problem.replace(/^（⚠️ |）$/g, '')}｜${rule}｜可能要在 GENERIC_CONFIG 加例外`);
    } else {
        console.log(`🧪✅ [建築][通用] ${where} 放好了｜${rule}`);
    }
    return result;
}

function travelText(reach) {
    if (reach.spectated) return '（/cgm 穿牆過去）';
    return reach.walked ? '（走過去）' : '';
}

/**
 * 做一個音階盒。飛行有時間限制，所以只在「放」的時候飛：飛到正上方 → 放下去 → 關掉飛行落在它上面 → 站著調音。
 * @returns {Promise<{ok: boolean, text?: string, reason?: string}>}
 */
async function buildOneNote(bot, target, isActive, nav = {}) {
    let method = '';
    let moveText = '';
    if (target.action === 'place') {
        const reach = await getWithinReach(bot, target.pos, isActive, nav);
        if (!reach.ok) return reach;
        moveText = travelText(reach);
        const placed = await placeNoteBlock(bot, target.pos);
        await afterPlace(bot, reach);
        if (!placed.ok) return placed;
        method = placed.method === 'air' ? ' 隔空放' : ' 點底下放';
    }
    if (!isActive()) return { ok: false, reason: '已停止' };

    // 調音：落地後搆不到（沒落在它上面）才再過去
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    moveText = moveText || travelText(reach);
    let tuned;
    try {
        tuned = await tuneNoteBlock(bot, target.pos, target.props.note, isActive);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!tuned.ok) return tuned;
    const now = readNote(bot, target.pos);
    const floating = isAirBelow(bot, target.pos);
    const instrumentOk = now && now.instrument === target.props.instrument;
    const instrumentText = floating ? '（懸空，底下蓋好後樂器會自動變對）' : instrumentOk ? '' : `（⚠️ 樂器是 ${now && now.instrument}）`;
    return {
        ok: true,
        text: `${method || ' 重調'}、按 ${tuned.clicks} 下${reach.flying ? '（在空中調）' : ''}${moveText}${instrumentText}`
    };
}

/**
 * 放一個簡單方塊：搆不到就飛過去（優先正上方），放完關掉飛行落地；不能飛就走過去。
 * @returns {Promise<{ok: boolean, text?: string, reason?: string}>}
 */
async function buildOneSimple(bot, target, isActive, nav = {}) {
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    let placed = { ok: true, method: 'tune' };
    let tuned = null;
    try {
        if (target.action !== 'tune') placed = await placeSimpleBlock(bot, target);
        // 光源亮度不對（放下去是物品的亮度，或現場本來就不對）：趁還搆得到，手拿光源右鍵調
        if (placed.ok && isActive() && lightNeedsTune(bot, target)) tuned = await setLightLevel(bot, target.pos, target.props.level, isActive);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!placed.ok) return logGeneric(bot, target, placed);
    if (target.action === 'tune' && tuned && !tuned.ok) return tuned;
    const tuneText = tuned ? (tuned.ok ? `、亮度 ${target.props.level}（按 ${tuned.clicks} 下）` : `（⚠️ 亮度沒調好：${tuned.reason}）`) : '';
    const methodText = { air: ' 隔空放', tune: ' 調亮度' }[placed.method] || ' 點旁邊放';
    // 會掉的方塊放完再看一次還在不在
    if (isGravityBlock(target.name)) await pause(500, isActive);
    const block = bot.blockAt(target.pos);
    if (!block || block.name !== target.name) return logGeneric(bot, target, { ok: false, reason: `放了但現在那格是 ${block ? block.name : '沒載入'}（掉下去了？）` });
    logGeneric(bot, target, placed);
    return { ok: true, text: `${methodText}${tuneText}${travelText(reach)}${tuned && !tuned.ok ? '' : describeStateProblem(bot, target)}` };
}

/**
 * 放一個紅石粉／中繼器：搆不到就飛過去放，放完馬上落地；中繼器落地後再站著調延遲（飛行有時間限制，不在空中調）。
 * 落地後搆不到（沒落在旁邊）才再過去。只要調延遲的中繼器（action 'tune'）直接過去右鍵。不能飛就走過去。
 * @returns {Promise<{ok: boolean, text?: string, reason?: string}>}
 */
async function buildOneRedstone(bot, target, isActive, nav = {}) {
    let method = ' 重調';
    let moveText = '';
    if (target.action === 'place') {
        const reach = await getWithinReach(bot, target.pos, isActive, nav);
        if (!reach.ok) return reach;
        moveText = travelText(reach);
        const placed = await placeRedstone(bot, target);
        await afterPlace(bot, reach);
        if (!placed.ok) return placed;
        method = placed.method === 'air' ? ' 隔空放' : ' 點底下放';
    }
    if (target.name === 'comparator') return finishComparator(bot, target, isActive, nav, method, moveText);
    if (target.name !== 'repeater') return { ok: true, text: `${method}${moveText}` };
    if (!isActive()) return { ok: false, reason: '已停止' };

    // 調延遲：落地後搆不到才再過去
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    moveText = moveText || travelText(reach);
    let tuned;
    try {
        tuned = await setRepeaterDelay(bot, target.pos, target.props.delay, isActive);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!tuned.ok) return tuned;
    return {
        ok: true,
        text: `${method}、延遲 ${target.props.delay}（按 ${tuned.clicks} 下${reach.flying ? '，在空中調' : ''}）${moveText}${describeFacingProblem(bot, target)}`
    };
}

/** 比較器放好後（或只要切模式的）：模式不對就站著右鍵切換。 */
async function finishComparator(bot, target, isActive, nav, method, moveText) {
    if (!isActive()) return { ok: false, reason: '已停止' };
    const want = target.props.mode;
    const block = bot.blockAt(target.pos);
    const now = block && block.name === 'comparator' ? worldProps(block).mode : undefined;
    if (!want || now === want) return { ok: true, text: `${method}${moveText}${describeFacingProblem(bot, target)}` };
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    let switched;
    try {
        switched = await setComparatorMode(bot, target.pos, want, isActive);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!switched.ok) return switched;
    return { ok: true, text: `${method}、模式 ${want}（按 ${switched.clicks} 下）${moveText || travelText(reach)}${describeFacingProblem(bot, target)}` };
}

/**
 * 放一個靠著別的方塊的方塊（火把、鐵軌、梯子、拉桿、按鈕、箱子…）：搆不到就飛過去放，放完馬上落地。
 * @returns {Promise<{ok: boolean, text?: string, reason?: string}>}
 */
async function buildOneAttached(bot, target, isActive, nav = {}) {
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    let placed;
    try {
        placed = await placeAttached(bot, target);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!placed.ok) return logGeneric(bot, target, placed);
    const problem = describeAttachedProblem(bot, target);
    logGeneric(bot, target, placed, problem);
    return { ok: true, text: `${placed.method === 'air' ? ' 隔空放' : ' 點旁邊的方塊放'}${travelText(reach)}${problem}` };
}

/**
 * 放一個形狀會變的方塊（樓梯、半磚、門、燈籠…）：搆不到就飛過去放；要打開的門、地板門放完右鍵打開。
 * action 'tune' 是已經放好、只差打開（關上）的。
 * @returns {Promise<{ok: boolean, text?: string, reason?: string}>}
 */
async function buildOneShaped(bot, target, isActive, nav = {}) {
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    let method = ' 開關';
    try {
        if (target.action !== 'tune') {
            const placed = await placeShaped(bot, target);
            if (!placed.ok) return placed;
            method = placed.method === 'air' ? ' 隔空放' : ' 點旁邊放';
        }
        if (isActive() && needsToggle(bot, target)) {
            const toggled = await toggleOpen(bot, target);
            if (!toggled.ok) return toggled;
        }
    } finally {
        await afterPlace(bot, reach);
    }
    return { ok: true, text: `${method}${travelText(reach)}${describeShapedProblem(bot, target)}` };
}

/**
 * 依現場比對列出要做的格子。
 * @returns {{summary: string, pool: any[], placeLeft: number, done: number, total: number, label: Function, buildOne: Function}}
 *   placeLeft：還要放幾個（要用材料的）；done：已經正確的個數
 */
/** 倒一桶水：搆不到就飛過去，倒完落地。失敗記 LOG（水源意外多，附上 BOT 站哪、看哪）。 */
async function buildOneWater(bot, target, isActive, nav = {}) {
    const reach = await getWithinReach(bot, target.pos, isActive, nav);
    if (!reach.ok) return reach;
    let placed;
    try {
        placed = await placeWater(bot, target);
    } finally {
        await afterPlace(bot, reach);
    }
    if (!placed.ok) {
        const p = bot.entity.position;
        console.log(`🪣❌ [建築][水源] (${target.pos.x}, ${target.pos.y}, ${target.pos.z}) ${placed.reason}｜BOT 在 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})${reach.flying ? '（飛著）' : ''}`);
        return placed;
    }
    return { ok: true, text: ` 倒水${travelText(reach)}` };
}

function planJob(bot, bp, { block, onlyFloating = false }) {
    const nav = { topY: bp.max.y }; // 飛遠一點時從藍圖最高點上方繞過去
    if (block === WATER) {
        const survey = surveyWater(bot, bp);
        const places = onlyFloating ? [] : survey.placeable;
        return {
            summary: describeWaterSurvey(survey),
            pool: places.map((t) => ({ ...t, action: 'place' })),
            placeLeft: places.length,
            done: survey.ok.length,
            total: survey.total,
            label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) 水源`,
            buildOne: (b, t, active) => buildOneWater(b, t, active, nav)
        };
    }
    if (block === NOTE_BLOCK) {
        const notes = surveyNoteBlocks(bot, bp);
        const places = onlyFloating ? notes.floating : [...notes.placeable, ...notes.floating];
        return {
            summary: describeNoteSurvey(notes),
            pool: [
                ...(onlyFloating ? [] : notes.retune.map((t) => ({ ...t, action: 'tune' }))),
                ...places.map((t) => ({ ...t, action: 'place' }))
            ],
            placeLeft: places.length,
            done: notes.ok.length,
            total: notes.total,
            label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${t.props.instrument} ${t.props.note}`,
            buildOne: (b, t, active) => buildOneNote(b, t, active, nav)
        };
    }
    if (isRedstoneBlock(block)) {
        const survey = surveyRedstone(bot, bp, block);
        // 紅石類不能懸空放（底下要撐得住），所以「只做懸空的」沒有東西可做
        const places = onlyFloating ? [] : survey.placeable;
        const extra = (t) => (block === 'repeater' ? ` ${t.props.facing} 延遲${t.props.delay}`
            : block === 'comparator' ? ` ${t.props.facing} ${t.props.mode}` : '');
        const label = (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}${extra(t)}`;
        return {
            summary: describeRedstoneSurvey(survey, displayName(block)),
            pool: [
                ...(onlyFloating ? [] : survey.retune.map((t) => ({ ...t, action: 'tune' }))),
                ...places.map((t) => ({ ...t, action: 'place' }))
            ],
            placeLeft: places.length,
            done: survey.ok.length,
            total: survey.total,
            label,
            buildOne: (b, t, active) => buildOneRedstone(b, t, active, nav)
        };
    }
    if (isAttachedBlock(block)) {
        const survey = surveyAttached(bot, bp, block);
        // 這些都要靠著別的方塊（箱子類雖然可以隔空放，「只做懸空的」還是不做）
        const places = onlyFloating ? [] : survey.placeable;
        const facingText = (t) => [t.props.face, t.props.facing, t.props.shape, t.props.orientation].filter(Boolean).join(' ');
        return {
            summary: describeAttachedSurvey(survey, displayName(block)),
            pool: places.map((t) => ({ ...t, action: 'place' })),
            placeLeft: places.length,
            done: survey.ok.length,
            total: survey.total,
            label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}${facingText(t) ? ` ${facingText(t)}` : ''}`,
            buildOne: (b, t, active) => buildOneAttached(b, t, active, nav)
        };
    }
    if (shapedKind(block)) {
        const survey = surveyShaped(bot, bp, block);
        const places = onlyFloating ? [] : survey.placeable;
        const stateText = (t) => [t.props.facing, t.props.half, t.props.type, t.props.hanging === 'true' ? '吊著' : ''].filter(Boolean).join(' ');
        return {
            summary: describeShapedSurvey(survey, displayName(block)),
            pool: [
                ...(onlyFloating ? [] : survey.toggle.map((t) => ({ ...t, action: 'tune' }))),
                ...places.map((t) => ({ ...t, action: 'place' }))
            ],
            placeLeft: places.length,
            done: survey.ok.length,
            total: survey.total,
            label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}${stateText(t) ? ` ${stateText(t)}` : ''}`,
            buildOne: (b, t, active) => buildOneShaped(b, t, active, nav)
        };
    }
    const survey = surveySimpleBlocks(bot, bp, block);
    const places = onlyFloating ? survey.floating : [...survey.placeable, ...survey.floating];
    return {
        summary: describeSimpleSurvey(survey, displayName(block)),
        pool: [
            ...(onlyFloating ? [] : survey.retune.map((t) => ({ ...t, action: 'tune' }))), // 光源亮度不對：過去調
            ...places.map((t) => ({ ...t, action: 'place' }))
        ],
        placeLeft: places.length,
        done: survey.ok.length,
        total: survey.total,
        label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}`,
        buildOne: (b, t, active) => buildOneSimple(b, t, active, nav)
    };
}

module.exports = { planJob, buildOneWater, buildOneNote, buildOneSimple, buildOneRedstone, buildOneAttached, buildOneShaped };
