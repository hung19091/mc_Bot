// 工地在第幾分流：私訊（或控制台）bp ts 37 就換，不用改 config、不用重開 BOT。
// 設了就蓋掉 config.BUILD.SITE_COMMANDS 裡的「/ts 分流」那步（沒有那步就補在最前面）；
// 沒設就照 SITE_COMMANDS 原本寫的。存在 build-site.json（不進 git），重開 BOT 還記得。
// 也拿來判斷「在不在工地」：同一個座標在別的分流不算在工地。
const fs = require('fs');
const path = require('path');
const config = require('../../config');
const { errorMessage } = require('../core/utils');

const ROOT = path.join(__dirname, '..', '..');
const SHARD_STEP = /^\/ts\s+(\d+)$/i;
const SWITCH_WAIT_S = 10; // 換分流比一般傳送久

const filePath = () => process.env.MC_BOT_BUILD_SITE_FILE || path.join(ROOT, 'build-site.json');

function load() {
    try {
        const data = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
        return Number.isInteger(data.shard) && data.shard > 0 ? data.shard : null;
    } catch {
        return null;
    }
}

/** bp ts 設定的分流；沒設回傳 null。 */
function savedShard() {
    return load();
}

/** SITE_COMMANDS 裡寫的分流（/ts 97）；沒寫回傳 null。 */
function configShard(commands = config.BUILD.SITE_COMMANDS || []) {
    for (const step of commands) {
        const match = String(step.cmd || '').trim().match(SHARD_STEP);
        if (match) return Number(match[1]);
    }
    return null;
}

/** 工地在第幾分流：bp ts 設的優先，沒設看 SITE_COMMANDS；都沒有回傳 null。 */
function siteShard() {
    return savedShard() ?? configShard();
}

/**
 * 設定工地分流（null 清掉，改回照 SITE_COMMANDS）。
 * @returns {{ok: boolean, reason?: string}}
 */
function setSiteShard(shard) {
    try {
        if (shard === null) {
            if (fs.existsSync(filePath())) fs.unlinkSync(filePath());
        } else {
            fs.writeFileSync(filePath(), JSON.stringify({ shard, updatedAt: new Date().toISOString() }, null, 2));
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: errorMessage(err) };
    }
}

/** 去工地要送的指令：bp ts 設了分流，就把 /ts 那步換成它（沒有那步補在最前面）。 */
function siteCommands(commands = config.BUILD.SITE_COMMANDS || []) {
    const saved = savedShard();
    if (saved === null) return commands;
    const rest = commands.filter((step) => !SHARD_STEP.test(String(step.cmd || '').trim()));
    const old = commands.find((step) => SHARD_STEP.test(String(step.cmd || '').trim()));
    return [{ cmd: `/ts ${saved}`, wait: (old && old.wait) || SWITCH_WAIT_S }, ...rest];
}

module.exports = { siteShard, savedShard, configShard, setSiteShard, siteCommands };
