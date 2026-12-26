// 死亡記錄（logs/死亡/日期_時間_死亡.txt）：死掉時另存一份現場，事後查是被什麼打死的。
// 記：死前最後幾次掉血（各掉多少、被誰打）、死亡位置和維度、當時在做什麼（模式）、附近 16 格的生物、
// 身上物品（界伏盒列出內容）、伺服器 TPS、小黑窗最近 300 行（死後等幾秒再寫，伺服器的死亡訊息也會包含進去）。
const { recentLogLines, writeEventLog } = require('./logFile');
const { errorMessage } = require('./utils');

const DEATH_CONFIG = {
    keepDamages: 10,       // 記最後幾次掉血
    damageWindowMs: 120000, // 只記死前這麼久內的
    hurtMatchMs: 500,       // 掉血前這麼久內的「被打」事件算是這次掉血的來源
    writeDelayMs: 3000      // 死後等這麼久再寫（等伺服器的死亡訊息）
};

const fmt = (date) => date.toTimeString().slice(0, 8);
const entityName = (entity) => (entity ? entity.username || entity.name || entity.type || '?' : null);

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{getMode?: () => string}} [hooks] getMode：現在在做什麼（task、mining、build…）
 * @returns {{remove: () => void}}
 */
function installDeathLog(bot, hooks = {}, options = {}) {
    const cfg = { ...DEATH_CONFIG, ...(options.config || {}) };
    const write = options.writeEventLog || writeEventLog;
    let damages = [];
    let lastHealth = typeof bot.health === 'number' ? bot.health : 20;
    let lastHurt = null; // { at, source }

    const onEntityHurt = (entity, source) => {
        if (entity !== bot.entity) return;
        lastHurt = { at: Date.now(), source: entityName(source) };
    };
    const onHealth = () => {
        const health = bot.health;
        if (typeof health !== 'number') return;
        const now = Date.now();
        if (health < lastHealth) {
            const source = lastHurt && now - lastHurt.at <= cfg.hurtMatchMs ? lastHurt.source : null;
            damages.push({ at: now, from: lastHealth, to: health, food: bot.food, source });
            damages = damages.filter((d) => now - d.at <= cfg.damageWindowMs).slice(-cfg.keepDamages);
        }
        lastHealth = health;
    };
    const onSpawn = () => {
        lastHealth = typeof bot.health === 'number' ? bot.health : 20;
    };
    const onDeath = () => {
        // 死的當下先記住現場（重生後位置、背包就變了）
        const scene = captureScene(bot, hooks, damages, cfg);
        damages = [];
        const timer = setTimeout(() => {
            const content = [...scene, '', '========== 小黑窗最近 300 行 ==========', ...recentLogLines(300), ''].join('\n');
            const file = write('死亡', '死亡', content);
            if (file) console.log(`📝 [死亡] 死亡現場記錄存在：${file}`);
        }, cfg.writeDelayMs);
        if (typeof timer.unref === 'function') timer.unref();
        const last = scene.lastDamage;
        console.log(`💀 [死亡] BOT 死了${last ? `（最後被 ${last} 打）` : ''}，${cfg.writeDelayMs / 1000} 秒後存現場記錄`);
    };

    bot.on('entityHurt', onEntityHurt);
    bot.on('health', onHealth);
    bot.on('spawn', onSpawn);
    bot.on('death', onDeath);
    return {
        remove: () => {
            bot.removeListener('entityHurt', onEntityHurt);
            bot.removeListener('health', onHealth);
            bot.removeListener('spawn', onSpawn);
            bot.removeListener('death', onDeath);
        }
    };
}

/** 死的當下的現場（文字行）。另外掛 lastDamage：最後一次掉血的來源。 */
function captureScene(bot, hooks, damages, cfg) {
    const safe = (fn) => {
        try {
            return fn();
        } catch (err) {
            return `（讀不到：${errorMessage(err)}）`;
        }
    };
    const p = bot.entity && bot.entity.position;
    const position = p ? `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` : '?';
    const damageLines = damages.length === 0
        ? ['  （沒有記到掉血，可能是一下就死、或剛登入）']
        : damages.map((d) => `  ${fmt(new Date(d.at))} 血量 ${round(d.from)} → ${round(d.to)}（-${round(d.from - d.to)}）${d.source ? `，被 ${d.source} 打` : ''}，飽食度 ${d.food ?? '?'}`);
    const nearby = safe(() => Object.values(bot.entities || {})
        .filter((e) => e !== bot.entity && e.position && p && e.position.distanceTo(p) <= 16 && e.name !== 'item' && e.name !== 'experience_orb')
        .map((e) => ({ e, d: e.position.distanceTo(p) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 20)
        .map(({ e, d }) => `${entityName(e)}（${d.toFixed(1)} 格）`)
        .join('、') || '無');
    const items = safe(() => require('../sort/shulker').describeItems(bot.inventory.items()));
    const tps = safe(() => require('./lagMonitor').currentTps());
    const lines = [
        `💀 BOT 死亡：${bot.username || ''}`,
        `時間：${new Date().toLocaleString()}`,
        `位置：${position}　維度：${safe(() => bot.game.dimension)}　在做：${safe(() => (hooks.getMode ? hooks.getMode() : '?'))}`,
        `伺服器 TPS：${tps ?? '還沒有資料'}`,
        `死前 ${cfg.damageWindowMs / 1000} 秒內的掉血（最後 ${cfg.keepDamages} 次）：`,
        ...damageLines,
        `附近 16 格：${nearby}`,
        `身上物品：${items}`
    ];
    const last = damages.slice().reverse().find((d) => d.source);
    lines.lastDamage = last ? last.source : null;
    return lines;
}

const round = (n) => Math.round(n * 10) / 10;

module.exports = { installDeathLog, captureScene, DEATH_CONFIG };
