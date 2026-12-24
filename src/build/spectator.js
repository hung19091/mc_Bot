// 卡住時的最後手段：/cgm 切到觀察者模式（可以穿牆），直直飛到目標旁邊，確認那裡身體塞得下再 /cgm 切回來。
// 觀察者模式一樣消耗伺服器的飛行時間，所以只在一般飛行飛不過去時才用，而且走直線、到了馬上切回來。
// 有沒有切成功看伺服器送來的遊戲模式（bot.game.gameMode），不靠讀聊天訊息。
const config = require('../../config');
const { Vec3 } = require('vec3');
const { isSpaceClear } = require('../task/flight');
const { stepToward } = require('./flyStep');
const { waitForCondition } = require('../core/utils');

const SPECTATOR_CONFIG = {
    enabled: true,
    switchTimeoutMs: 4000,       // 送出 /cgm 後等遊戲模式改變
    settleMs: 600,               // 切回來後等一下，看伺服器有沒有把 BOT 傳回別的地方
    movedBackDistance: 1.5,      // 切回來後離原本位置超過這麼遠，當成被傳回去了
    cooldownMs: 10 * 60 * 1000,  // /cgm 切不過去（例如飛行時間用完）就這麼久不再試
    maxTicks: 2400,              // 最多穿牆飛 120 秒
    safeSearchUp: 20             // 要切回來的位置塞不下身體時，往上找幾格空位
};

const cooldownUntil = new WeakMap(); // bot → 時間
const savedGravity = new WeakMap();  // bot → 進觀察者模式前的重力（觀察者模式期間關掉重力，等切回來的時候才不會往下掉）

function holdStill(bot) {
    if (!savedGravity.has(bot)) savedGravity.set(bot, bot.physics.gravity);
    bot.physics.gravity = 0;
    bot.entity.velocity.set(0, 0, 0);
}

function restoreGravity(bot) {
    if (!savedGravity.has(bot)) return;
    bot.physics.gravity = savedGravity.get(bot);
    savedGravity.delete(bot);
}

function command() {
    return (config.BUILD && config.BUILD.SPECTATOR_CMD) || '/cgm';
}

function isSpectator(bot) {
    return Boolean(bot.game) && bot.game.gameMode === 'spectator';
}

/** 現在能不能用 /cgm（有開、沒在冷卻）。 */
function available(bot) {
    return SPECTATOR_CONFIG.enabled && Date.now() >= (cooldownUntil.get(bot) || 0);
}

function fmt(pos) {
    return `(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`;
}

/** 送 /cgm 切到觀察者模式。切不過去就進入冷卻，回傳 false。 */
async function enter(bot, isActive) {
    if (isSpectator(bot)) {
        holdStill(bot);
        return true;
    }
    if (!available(bot)) return false;
    bot.chat(command());
    const ok = await waitForCondition(() => isSpectator(bot), SPECTATOR_CONFIG.switchTimeoutMs, () => !isActive());
    if (ok) holdStill(bot);
    if (!ok && isActive()) {
        cooldownUntil.set(bot, Date.now() + SPECTATOR_CONFIG.cooldownMs);
        console.log(`👻 [建築] ${command()} 沒有切到觀察者模式（現在是 ${bot.game && bot.game.gameMode}），${SPECTATOR_CONFIG.cooldownMs / 60000} 分鐘內不再用`);
    }
    return ok;
}

/** 從 pos 往上找第一個身體塞得下的位置（pos 本身可以就回傳 pos）。 */
function findSafeSpot(bot, pos) {
    for (let dy = 0; dy <= SPECTATOR_CONFIG.safeSearchUp; dy++) {
        const feet = dy === 0 ? pos : new Vec3(Math.floor(pos.x) + 0.5, Math.floor(pos.y) + dy, Math.floor(pos.z) + 0.5);
        if (isSpaceClear(bot, feet)) return feet;
    }
    return null;
}

/** 觀察者模式下直線飛到 target（穿牆，不檢查方塊）。 */
async function moveThrough(bot, target, isActive) {
    let pulledBack = false;
    const onForcedMove = () => { pulledBack = true; };
    bot.on('forcedMove', onForcedMove);
    let velocity = new Vec3(0, 0, 0);
    try {
        for (let ticks = 0; ticks < SPECTATOR_CONFIG.maxTicks; ticks++) {
            if (!isActive()) return { ok: false, reason: '已停止' };
            if (pulledBack) return { ok: false, reason: '伺服器把 BOT 拉回原位' };
            if (!isSpectator(bot)) return { ok: false, reason: '飛到一半被切出觀察者模式' };
            const step = stepToward(bot.entity.position, velocity, target);
            velocity = step.velocity;
            bot.entity.velocity.set(0, 0, 0);
            bot.entity.position = step.next;
            await new Promise((resolve) => bot.once('physicsTick', resolve));
            if (step.arrived) return { ok: true };
        }
        return { ok: false, reason: '飛太久還沒到' };
    } finally {
        bot.removeListener('forcedMove', onForcedMove);
    }
}

/**
 * 切回原本的模式：先確認現在的位置身體塞得下（塞不下就往上找空位飛過去），再送 /cgm。
 * @returns {Promise<{ok: boolean, movedBack?: boolean, reason?: string}>}
 */
async function leave(bot, isActive = () => true) {
    if (!isSpectator(bot)) {
        restoreGravity(bot);
        return { ok: true };
    }
    holdStill(bot); // 例如斷線重連後還在觀察者模式
    const safe = findSafeSpot(bot, bot.entity.position);
    if (!safe) return { ok: false, reason: `${fmt(bot.entity.position)} 上方 ${SPECTATOR_CONFIG.safeSearchUp} 格都塞不下身體，不敢切回來` };
    if (safe.distanceTo(bot.entity.position) > 0.01) {
        console.log(`👻 [建築] ${fmt(bot.entity.position)} 塞不下身體，先移到 ${fmt(safe)} 再切回來`);
        await moveThrough(bot, safe, isActive);
    }
    const before = bot.entity.position.clone();
    for (let attempt = 1; attempt <= 2; attempt++) {
        bot.chat(command());
        if (await waitForCondition(() => !isSpectator(bot), SPECTATOR_CONFIG.switchTimeoutMs)) {
            await new Promise((resolve) => setTimeout(resolve, SPECTATOR_CONFIG.settleMs));
            restoreGravity(bot); // 等完才放重力：呼叫端拿到結果馬上就能接著懸停，中間不會往下掉
            const movedBack = bot.entity.position.distanceTo(before) > SPECTATOR_CONFIG.movedBackDistance;
            if (movedBack) console.log(`👻 [建築] 切回來後被傳到 ${fmt(bot.entity.position)}（本來在 ${fmt(before)}）`);
            return { ok: true, movedBack };
        }
    }
    return { ok: false, reason: `送了兩次 ${command()} 還在觀察者模式` };
}

/**
 * 換模式、傳送之前先確定不在觀察者模式：在的話就地安全切回來（塞不下身體會先往上找空位）。
 * 以前先停模式、/warp 回基地才切回來，結果在牆裡切回生存模式窒息。
 * @param {import('mineflayer').Bot} bot
 * @param {string} why 為什麼要切回來（印在小黑窗）
 * @returns {Promise<{ok: boolean, reason?: string}>} 不在觀察者模式也回傳 ok
 */
async function leaveBeforeSwitch(bot, why) {
    if (!bot || !bot.entity || !isSpectator(bot)) return { ok: true };
    console.log(`👻 [觀察者] ${why}：先切回原本的模式，再換工作或傳送`);
    const left = await leave(bot);
    if (!left.ok) console.log(`❌ [觀察者] 切不回來：${left.reason}`);
    return left;
}

module.exports = { SPECTATOR_CONFIG, isSpectator, available, enter, leave, moveThrough, findSafeSpot, command, leaveBeforeSwitch };
