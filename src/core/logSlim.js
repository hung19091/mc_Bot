// 精簡舊的記錄檔（還是一般文字檔，控制台照樣讀得到收入）：只刪確定是冗餘的行，其他一行都不動。
// 1. 拉霸動畫：以前每 50 毫秒的標題都記一行（一天上萬行），照現在的寫法重播成每抽一行（payout.js 的 createLotteryLogger）
// 2. 封包讀錯的「Chunk size is …」長行：照現在小黑窗的規則，粒子（world_particles）刪掉、爆炸濃縮成一行（10 秒內只留一行）
// 已經精簡過的檔案再跑一次不會變。
const { createLotteryLogger } = require('../task/payout');

const LINE_PATTERN = /^(\[(\d{2}):(\d{2}):(\d{2})\.(\d{3})\](?: \[錯誤\])?) (.*)$/;
const TITLE_PATTERN = /^🎰 \[抽獎\] 標題\((\w+)\)：(.*)$/;
const EXPLOSION_GAP_MS = 10000;

/**
 * @param {string} text 一天的記錄檔內容
 * @returns {{text: string, before: number, after: number}} 精簡後的內容、前後行數
 */
function slimLogText(text) {
    const lines = text.split(/\r?\n/);
    const trailingNewline = lines.length > 0 && lines[lines.length - 1] === '';
    if (trailingNewline) lines.pop();
    const out = [];
    let prefix = '';
    const lottery = createLotteryLogger((line) => out.push(`${prefix} ${line}`));
    let lastExplosionMs = -Infinity;

    for (const line of lines) {
        const m = line.match(LINE_PATTERN);
        if (!m) {
            out.push(line);
            continue;
        }
        const [, head, hh, mm, ss, ms, body] = m;
        const title = body.match(TITLE_PATTERN);
        if (title) {
            prefix = head;
            lottery.onTitle(title[2], title[1]);
            continue;
        }
        if (body.startsWith('Chunk size is')) {
            if (body.includes('"name":"world_particles"')) continue;
            if (body.includes('"name":"explosion"')) {
                const at = ((Number(hh) * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + Number(ms);
                if (at - lastExplosionMs < EXPLOSION_GAP_MS && at >= lastExplosionMs) continue;
                lastExplosionMs = at;
                const pos = body.match(/"x":(-?[\d.]+),"y":(-?[\d.]+),"z":(-?[\d.]+)/);
                out.push(`${head} 💥 [爆炸] 偵測到附近有爆炸${pos ? `（${pos.slice(1).map((v) => Math.floor(Number(v))).join(', ')}）` : ''}`);
                continue;
            }
        }
        out.push(line);
    }
    return { text: out.join('\n') + (trailingNewline ? '\n' : ''), before: lines.length, after: out.length };
}

module.exports = { slimLogText };
