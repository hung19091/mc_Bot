// 分流：側邊欄第一行「▲ 你位於 分流37-主世界」看得出 BOT 在幾分流；不在要的分流就送 /ts 37 切過去，
// 等側邊欄變成那個分流才算切好。分類倉儲（倉庫只在某個分流）出發前用。
const { readSidebar } = require('./scoreboard');
const { sleep } = require('./utils');

const SHARD_CONFIG = {
    command: '/ts',         // 切分流的指令：/ts 37
    switchWaitMs: 30000,    // 送出後最多等多久側邊欄變成新的分流
    settleMs: 3000,         // 切好後再等一下讓區塊、側邊欄載入
    attempts: 2
};

const SHARD_PATTERN = /分流\s*(\d+)/;

/** 從側邊欄的文字讀出分流編號；讀不到回傳 null。 */
function parseShard(lines) {
    for (const line of lines || []) {
        const match = String(line).match(SHARD_PATTERN);
        if (match) return Number(match[1]);
    }
    return null;
}

/** BOT 目前在幾分流（讀側邊欄）；側邊欄還沒出來或沒寫分流回傳 null。 */
function currentShard(bot) {
    const sidebar = readSidebar(bot);
    return sidebar ? parseShard(sidebar.lines.map((line) => line.text)) : null;
}

/**
 * 確認 BOT 在第 shard 分流，不在就切過去。shard 沒設定（null、0）就不管。
 * @param {import('mineflayer').Bot} bot
 * @param {number|null} shard
 * @param {() => boolean} isActive
 * @param {{label?: string, timing?: object, readShard?: (bot: any) => number|null}} [options] timing、readShard 測試用
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function ensureShard(bot, shard, isActive, { label = '分流', timing = {}, readShard = currentShard } = {}) {
    if (!shard) return { ok: true };
    const settings = { ...SHARD_CONFIG, ...timing };
    const before = readShard(bot);
    if (before === shard) {
        console.log(`🧭 [${label}] 目前在 ${shard} 分流，不用切`);
        return { ok: true };
    }
    const command = `${settings.command} ${shard}`;
    for (let attempt = 1; attempt <= settings.attempts && isActive(); attempt++) {
        console.log(`🧭 [${label}] 目前在 ${before === null ? '（側邊欄讀不到分流）' : `${before} 分流`}，切到 ${shard} 分流：${command}${attempt > 1 ? `（第 ${attempt} 次）` : ''}`);
        bot.chat(command);
        const since = Date.now();
        while (isActive() && Date.now() - since < settings.switchWaitMs) {
            if (readShard(bot) === shard) {
                await sleep(settings.settleMs);
                console.log(`✅ [${label}] 已切到 ${shard} 分流`);
                return { ok: true };
            }
            await sleep(Math.min(200, settings.switchWaitMs));
        }
    }
    if (!isActive()) return { ok: false, reason: 'cancelled' };
    const now = readShard(bot);
    return { ok: false, reason: `送了 ${command} 還是沒切到 ${shard} 分流（側邊欄顯示 ${now === null ? '讀不到分流' : `${now} 分流`}）` };
}

module.exports = { ensureShard, currentShard, parseShard, SHARD_CONFIG };
