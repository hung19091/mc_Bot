// 音階盒：放下去、調音。
// 樂器由底下的方塊決定（玻璃 hat、木板 bass、黏土 flute、乾草 banjo、石頭 basedrum、沙 snare、泥土等 harp），
// BOT 不用管，只要底下蓋對；音高 0~24，剛放下是 0，右鍵一次 +1，24 再按回到 0。
const { Vec3 } = require('vec3');
const { sleep, waitForCondition, errorMessage } = require('../core/utils');
const { worldProps } = require('./survey');
const { holdItem } = require('./holdItem');

const NOTE_CONFIG = {
    clickGapMs: 120,       // 每次右鍵之間等一下，太快伺服器可能漏掉
    verifyTimeoutMs: 2500, // 按完後等伺服器回報音高
    tuneAttempts: 3,
    airPlace: true,        // 先試隔空放（Litematica 簡單放置的做法），失敗再點底下方塊的上面
    airPlaceWaitMs: 1500   // 隔空放後等伺服器回報那格變成音階盒
};

const NOTE_STEPS = 25;
const UP = new Vec3(0, 1, 0);

/** 從 current 調到 target 要右鍵幾次。 */
function noteClicks(current, target) {
    return ((Number(target) - Number(current)) % NOTE_STEPS + NOTE_STEPS) % NOTE_STEPS;
}

function readNote(bot, pos) {
    const block = bot.blockAt(pos);
    return block && block.name === 'note_block' ? worldProps(block) : null;
}

/**
 * 隔空放：直接「點」要放的那一格（空氣）。原版伺服器看到點的是空氣這種可取代的方塊，就把方塊放在那一格，
 * 不用旁邊有方塊可以依靠。
 */
async function airPlace(bot, pos) {
    await bot._genericPlace(bot.blockAt(pos), UP, { swingArm: 'right', delta: new Vec3(0.5, 0.5, 0.5) });
    return waitForCondition(() => Boolean(readNote(bot, pos)), NOTE_CONFIG.airPlaceWaitMs);
}

/**
 * 在 pos 放一個音階盒：先隔空放，不行再點底下那格的上面。
 * @returns {Promise<{ok: boolean, method?: 'air'|'base', reason?: string}>}
 */
async function placeNoteBlock(bot, pos) {
    const item = bot.inventory.items().find((it) => it.name === 'note_block');
    if (!item) return { ok: false, reason: '身上沒有音階盒' };
    try {
        if (!(await holdItem(bot, 'note_block'))) return { ok: false, reason: `音階盒 換不到手上（伺服器一直退回）` };
        if (NOTE_CONFIG.airPlace) {
            if (await airPlace(bot, pos)) return { ok: true, method: 'air' };
            console.log(`⚠️ [建築] ${pos} 隔空放沒反應，改點底下的方塊`);
        }
        await bot.placeBlock(bot.blockAt(pos.offset(0, -1, 0)), UP);
    } catch (err) {
        if (readNote(bot, pos)) return { ok: true, method: 'base' }; // 逾時但其實放上去了
        return { ok: false, reason: `放不下去：${errorMessage(err)}` };
    }
    return readNote(bot, pos) ? { ok: true, method: 'base' } : { ok: false, reason: '放了但那格不是音階盒' };
}

/**
 * 把 pos 的音階盒調到 target 音高。按完會讀伺服器回報的實際音高，不對就重算再按。
 * @returns {Promise<{ok: boolean, clicks: number, reason?: string}>}
 */
async function tuneNoteBlock(bot, pos, target, isActive) {
    let total = 0;
    for (let attempt = 1; attempt <= NOTE_CONFIG.tuneAttempts; attempt++) {
        const props = readNote(bot, pos);
        if (!props) return { ok: false, clicks: total, reason: '那格沒有音階盒' };
        const clicks = noteClicks(props.note, target);
        if (clicks === 0) return { ok: true, clicks: total };
        for (let i = 0; i < clicks; i++) {
            if (!isActive()) return { ok: false, clicks: total, reason: '已停止' };
            // 點上面那一面：手上拿著音階盒點側面或上面都是調音，不會放方塊（只有頭顱點上面才會放）
            await bot.activateBlock(bot.blockAt(pos), UP);
            total += 1;
            await sleep(NOTE_CONFIG.clickGapMs);
        }
        await waitForCondition(() => {
            const now = readNote(bot, pos);
            return Boolean(now) && now.note === String(target);
        }, NOTE_CONFIG.verifyTimeoutMs, () => !isActive());
    }
    const final = readNote(bot, pos);
    return final && final.note === String(target)
        ? { ok: true, clicks: total }
        : { ok: false, clicks: total, reason: `調了 ${NOTE_CONFIG.tuneAttempts} 輪，音高是 ${final ? final.note : '?'}，要 ${target}` };
}

module.exports = { noteClicks, placeNoteBlock, tuneNoteBlock, readNote, NOTE_CONFIG };
