// 每種方塊「列出要做的格子」和「做一格」的方法。測試模式和全部蓋共用。
const { surveyNoteBlocks, describeNoteSurvey, isAirBelow } = require('./survey');
const { endHover, getWithinReach } = require('./hover');
const { placeNoteBlock, tuneNoteBlock, readNote } = require('./noteBlock');
const { surveySimpleBlocks, describeSimpleSurvey, placeSimpleBlock, describeStateProblem } = require('./simpleBlock');
const { surveyRedstone, describeRedstoneSurvey, placeRedstone, setRepeaterDelay, describeFacingProblem } = require('./redstoneBlock');
const { NOTE_BLOCK, displayName, isGravityBlock, isRedstoneBlock } = require('./blockNames');
const { pause } = require('./site');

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
        if (reach.flying) await endHover(bot);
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
        if (reach.flying) await endHover(bot);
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
    let placed;
    try {
        placed = await placeSimpleBlock(bot, target);
    } finally {
        if (reach.flying) await endHover(bot);
    }
    if (!placed.ok) return placed;
    // 會掉的方塊放完再看一次還在不在
    if (isGravityBlock(target.name)) await pause(500, isActive);
    const block = bot.blockAt(target.pos);
    if (!block || block.name !== target.name) return { ok: false, reason: `放了但現在那格是 ${block ? block.name : '沒載入'}（掉下去了？）` };
    return { ok: true, text: `${placed.method === 'air' ? ' 隔空放' : ' 點旁邊放'}${travelText(reach)}${describeStateProblem(bot, target)}` };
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
        if (reach.flying) await endHover(bot);
        if (!placed.ok) return placed;
        method = placed.method === 'air' ? ' 隔空放' : ' 點底下放';
    }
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
        if (reach.flying) await endHover(bot);
    }
    if (!tuned.ok) return tuned;
    return {
        ok: true,
        text: `${method}、延遲 ${target.props.delay}（按 ${tuned.clicks} 下${reach.flying ? '，在空中調' : ''}）${moveText}${describeFacingProblem(bot, target)}`
    };
}

/**
 * 依現場比對列出要做的格子。
 * @returns {{summary: string, pool: any[], placeLeft: number, done: number, total: number, label: Function, buildOne: Function}}
 *   placeLeft：還要放幾個（要用材料的）；done：已經正確的個數
 */
function planJob(bot, bp, { block, onlyFloating = false }) {
    const nav = { topY: bp.max.y }; // 飛遠一點時從藍圖最高點上方繞過去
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
        const label = (t) => (block === 'repeater'
            ? `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)} ${t.props.facing} 延遲${t.props.delay}`
            : `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}`);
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
    const survey = surveySimpleBlocks(bot, bp, block);
    const places = onlyFloating ? survey.floating : [...survey.placeable, ...survey.floating];
    return {
        summary: describeSimpleSurvey(survey, displayName(block)),
        pool: places.map((t) => ({ ...t, action: 'place' })),
        placeLeft: places.length,
        done: survey.ok.length,
        total: survey.total,
        label: (t) => `(${t.pos.x}, ${t.pos.y}, ${t.pos.z}) ${displayName(block)}`,
        buildOne: (b, t, active) => buildOneSimple(b, t, active, nav)
    };
}

module.exports = { planJob, buildOneNote, buildOneSimple, buildOneRedstone };
