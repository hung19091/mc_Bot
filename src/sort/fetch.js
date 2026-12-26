// 取物（物資定位）：BOT 到倉儲區、走到那種物品的箱子前面，送 /tpahere 把主人拉過來，主人到了 BOT 就回基地待命。
// 倉儲清單（storage-map.json）記著每種物品在哪個箱子，所以 BOT 知道要站哪裡。
//
// 拉誰：主人和 BOTS 裡的帳號之間「另一個」——HIRO_NAGA 帶路就拉主人 HIRO_QQX；主人帳號當 BOT 帶路就拉 HIRO_NAGA
// （人玩哪個帳號，就叫另一個 BOT 帶路）。第三個人不拉：/tpahere 等於把人帶進倉庫，倉庫位置、箱子裡的東西都會被看到。
// 被拉的人要在遊戲裡按 /tpaccept。帶路的帳號自己要有 /homes storage（在倉儲區門口 sethome storage）。
const config = require('../../config');
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const map = require('./sortMap');
const { withSafeMovements } = require('./safeWalk');
const { zhName, resolveItemName } = require('../core/itemNames');
const { ensureShard } = require('../core/shard');
const { blinkTravel } = require('../core/blink');
const { warpHome } = require('../task/home');
const { sleep, withTimeout, haltBot, errorMessage, conciseChatText } = require('../core/utils');

const FETCH_CONFIG = {
    acceptWaitMs: 90000,    // 送出 /tpahere 後等主人接受、傳送過來多久
    arriveDistance: 6,      // 主人出現在 BOT 這麼近就算到了
    stayMs: 0,              // 主人到了之後 BOT 再待多久才走（0 = 馬上走，不擋視線）
    walkTimeoutMs: 20000,
    deniedPattern: /拒絕|過期|取消|不在線|離線|找不到玩家/,
    nearStorage: 64         // 傳送後離物品箱子超過這麼遠：這個帳號的 /homes storage 不在倉儲區
};

/**
 * 要拉誰過來：主人和 BOTS 帳號裡「不是自己」的第一個（主人優先）。都是自己（只有一個帳號）回傳 null。
 * @param {string} self BOT 自己的帳號
 * @param {{MY_MASTER_ID?: string, BOTS?: Array<{username?: string}>}} [cfg]
 */
function guideTarget(self, cfg = config) {
    const names = [cfg.MY_MASTER_ID, ...(cfg.BOTS || []).map((b) => b && b.username)].filter(Boolean);
    const me = String(self || '').toLowerCase();
    return names.find((name) => name.toLowerCase() !== me) || null;
}

/**
 * 在倉儲清單裡找物品：英文 ID、中文名（清單記的）完全一樣先，再用物品名稱表解析，最後部分符合。
 * @param {object} items 倉儲清單的 items
 * @param {string} query
 * @param {object|null} registry bot.registry（解析中文名用）
 * @returns {{name: string, entry: object}|{error: string}}
 */
function findStored(items, query, registry = null) {
    const text = String(query || '').trim();
    if (!text) return { error: '沒有寫要取什麼物品' };
    const lower = text.toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_');
    const zhOf = (name) => items[name].zh || zhName(name);
    if (items[lower]) return { name: lower, entry: items[lower] };
    const exact = Object.keys(items).filter((name) => zhOf(name) === text);
    if (exact.length === 1) return { name: exact[0], entry: items[exact[0]] };
    if (registry) {
        const resolved = resolveItemName(registry, text);
        if (resolved.name && items[resolved.name]) return { name: resolved.name, entry: items[resolved.name] };
    }
    const partial = Object.keys(items).filter((name) => name.includes(lower) || zhOf(name).includes(text));
    if (partial.length === 1) return { name: partial[0], entry: items[partial[0]] };
    if (partial.length > 1) return { error: `「${text}」符合好幾種：${partial.slice(0, 8).map(zhOf).join('、')}，請打完整名稱` };
    return { error: `倉庫裡沒有「${text}」（倉儲清單只記 BOT 分類過的物品）` };
}

/** 倉儲清單的物品列表（控制台下拉選單用）：[{ id, zh }]，照中文名排序。 */
function storedList(data) {
    return Object.entries(data.items || {})
        .map(([id, entry]) => ({ id, zh: entry.zh || zhName(id) }))
        .sort((a, b) => a.zh.localeCompare(b.zh, 'zh-Hant'));
}

/** 走到 pos 那一格（開了瞬移先瞬移）。 */
async function walkTo(bot, pos, isActive) {
    const goal = new goals.GoalBlock(pos.x, pos.y, pos.z);
    try {
        haltBot(bot);
        // 倉儲區不挖不墊（地板是主人鋪的）
        await withSafeMovements(bot, async (movements) => {
            const blink = await blinkTravel(bot, goal, { movements, isActive, label: '取物瞬移' });
            if (!blink.arrived && isActive()) await withTimeout(bot.pathfinder.goto(goal), FETCH_CONFIG.walkTimeoutMs, '走路逾時');
        });
    } catch (err) {
        if (isActive()) console.log(`⚠️ [取物] 走到 (${pos.x}, ${pos.y}, ${pos.z}) 失敗：${errorMessage(err)}`);
    } finally {
        haltBot(bot);
    }
    return bot.entity.position.distanceTo(pos.offset(0.5, 0, 0.5)) <= 1.5;
}

/** 等主人傳送到 BOT 旁邊；主人拒絕、請求過期就提早結束。回傳 { ok, reason }。 */
async function waitForMaster(bot, master, isActive) {
    let denied = null;
    const onMessage = (message, position) => {
        const text = String(message).trim();
        if (position === 'system' && !text.includes(' -> ') && FETCH_CONFIG.deniedPattern.test(text)) denied = text;
    };
    // 主人一出現或一動就檢查（不等下一次輪詢），到了 BOT 馬上走，少擋一點視線
    let arrived = false;
    const near = () => {
        const entity = bot.players[master] && bot.players[master].entity;
        return Boolean(entity) && entity.position.distanceTo(bot.entity.position) <= FETCH_CONFIG.arriveDistance;
    };
    const onEntity = (entity) => { if (entity && entity.username === master && near()) arrived = true; };
    bot.on('messagestr', onMessage);
    bot.on('entitySpawn', onEntity);
    bot.on('entityMoved', onEntity);
    try {
        const since = Date.now();
        while (isActive() && Date.now() - since < FETCH_CONFIG.acceptWaitMs) {
            if (arrived || near()) return { ok: true };
            if (denied) return { ok: false, reason: `伺服器說：「${denied.slice(0, 40)}」` };
            await sleep(100);
        }
        return { ok: false, reason: isActive() ? `等了 ${FETCH_CONFIG.acceptWaitMs / 1000} 秒主人沒傳送過來（沒按 /tpaccept？）` : 'cancelled' };
    } finally {
        bot.removeListener('messagestr', onMessage);
        bot.removeListener('entitySpawn', onEntity);
        bot.removeListener('entityMoved', onEntity);
    }
}

/**
 * 取物：到倉儲區 → 走到物品箱子前面 → /tpahere 主人 → 主人到了回基地待命。
 * @param {import('mineflayer').Bot} bot
 * @param {string} query 物品中文名或英文 ID
 * @param {() => boolean} isActive
 * @param {(text: string) => void} reply 回覆主人
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function fetchItem(bot, query, isActive, reply) {
    const { settings } = require('./sortItems'); // 用到才載入，避免載入順序繞圈
    const s = settings();
    const problem = map.layoutProblem(s);
    if (problem) return { ok: false, reason: problem };
    let data;
    try {
        data = map.loadMap(map.mapPath(s));
    } catch (err) {
        return { ok: false, reason: errorMessage(err) };
    }
    const found = findStored(data.items, query, bot.registry);
    if (found.error) return { ok: false, reason: found.error };
    const master = guideTarget(bot.username);
    if (!master) return { ok: false, reason: '找不到要拉的帳號（config 的 MY_MASTER_ID、BOTS 只有自己）' };
    const label = found.entry.zh || zhName(found.name);
    const base = new Vec3(...found.entry.pos);
    const front = map.frontOf(s, base);

    const shard = await ensureShard(bot, s.SHARD, isActive, { label: '取物' });
    if (!shard.ok) return { ok: false, reason: shard.reason };
    await warpHome(bot, isActive, { command: s.COMMAND, label: '取物：到倉儲區', timing: { attempts: 1, arriveWaitMs: Math.max(s.WAIT * 1000, 10000) } });
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    if (bot.entity.position.distanceTo(front) > FETCH_CONFIG.nearStorage) {
        return { ok: false, reason: `${bot.username} 送了 ${s.COMMAND} 後不在倉儲區附近（在 ${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}）：這個帳號要在倉儲區門口設 home（私訊 sethome storage）` };
    }
    if (!(await walkTo(bot, front, isActive))) {
        if (!isActive()) return { ok: false, reason: 'cancelled' };
        return { ok: false, reason: `走不到 ${label} 的箱子 (${base.x}, ${base.y}, ${base.z}) 前面` };
    }

    console.log(`📍 [取物] 到 ${label} 的箱子前面了 (${front.x}, ${front.y}, ${front.z})，拉主人過來：/tpahere ${master}`);
    const where = `📍 我在 ${label} 的箱子前面（${s.SHARD ? `${s.SHARD} 分流 ` : ''}${front.x}, ${front.y}, ${front.z}），送出傳送請求了，請 /tpaccept（${FETCH_CONFIG.acceptWaitMs / 1000} 秒內）`;
    if (master === config.MY_MASTER_ID) {
        reply(where);
    } else {
        // 拉的是另一個 BOT 帳號（人正在玩那個帳號）：私訊它
        const prefix = `/m ${master} `;
        bot.chat(prefix + conciseChatText(where, prefix).text);
        console.log(`↩️ [取物] 私訊 ${master}：${where}`);
    }
    // 轉頭看著箱子：有些伺服器傳送會沿用 BOT 的面向，主人落地就是看著箱子
    try {
        await bot.lookAt(base.offset(0.5, 0.5, 0.5), true);
    } catch (err) { /* 轉不了頭不影響 */ }
    bot.chat(`/tpahere ${master}`);
    const came = await waitForMaster(bot, master, isActive);
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    if (came.ok) {
        console.log(`✅ [取物] ${master} 到了，回基地待命`);
        if (FETCH_CONFIG.stayMs > 0) await sleep(FETCH_CONFIG.stayMs);
    }
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    await warpHome(bot, isActive, { command: config.WARP_BASE_COMMAND, label: '取物完回基地待命' });
    return came.ok ? { ok: true, label, target: master } : { ok: false, reason: came.reason };
}

module.exports = { fetchItem, findStored, storedList, guideTarget, waitForMaster, FETCH_CONFIG };
