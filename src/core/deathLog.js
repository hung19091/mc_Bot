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

// 傷害種類（damage_event 封包的 sourceTypeId 對到登入時伺服器送的 damage_type 清單）說成人話；沒列的直接印英文
const DAMAGE_NAMES = {
    fall: '摔落', fell_out_of_world: '掉進虛空', out_of_world: '掉進虛空', mob_attack: '怪物近身攻擊', mob_attack_no_aggro: '怪物近身攻擊',
    player_attack: '玩家攻擊', arrow: '箭', mob_projectile: '投射物（界伏蚌子彈、火球…）', explosion: '爆炸', player_explosion: '爆炸',
    lava: '岩漿', in_fire: '火', on_fire: '著火', drown: '溺水', starve: '餓', cactus: '仙人掌', fly_into_wall: '撞牆',
    in_wall: '卡在方塊裡', magic: '魔法', indirect_magic: '魔法', wither: '凋零', generic: '一般', thorns: '荊棘', sting: '蜜蜂', hot_floor: '岩漿塊'
};

/** 從 registry_data（1.20.2 起在 configuration 階段送）或登入封包的 dimensionCodec 讀出 damage_type：id → 名字。 */
function readDamageTypes(codec) {
    try {
        const nbt = require('prismarine-nbt');
        const simple = codec && codec.type === 'compound' ? nbt.simplify(codec) : codec;
        const list = simple && simple['minecraft:damage_type'] && simple['minecraft:damage_type'].value;
        if (!Array.isArray(list)) return null;
        const names = [];
        for (const entry of list) names[entry.id] = String(entry.name).replace('minecraft:', '');
        return names;
    } catch {
        return null;
    }
}

/** damage_event 說成「摔落」「怪物近身攻擊（enderman）」「投射物（shulker_bullet ← shulker）」。 */
function describeDamageEvent(packet, damageTypes, entities) {
    const type = damageTypes && damageTypes[packet.sourceTypeId];
    const label = type ? (DAMAGE_NAMES[type] || type) : `傷害種類 #${packet.sourceTypeId}`;
    const nameOf = (idPlusOne) => (idPlusOne > 0 ? entityName(entities[idPlusOne - 1]) || `實體 #${idPlusOne - 1}` : null);
    const cause = nameOf(packet.sourceCauseId);
    const direct = nameOf(packet.sourceDirectId);
    const who = direct && cause && direct !== cause ? `${direct} ← ${cause}` : cause || direct;
    return who ? `${label}（${who}）` : label;
}

/** 掉血當下的狀況：位置、有沒有站在地上、飄浮／緩降效果（1/1 08:16 終界掉血後摔死，事後看不出是怎麼飛上去的）。 */
function bodyState(bot) {
    const e = bot.entity;
    if (!e || !e.position) return '';
    const parts = [`(${e.position.x.toFixed(1)}, ${e.position.y.toFixed(1)}, ${e.position.z.toFixed(1)})`, e.onGround ? '站在地上' : '在空中'];
    const effects = Object.values(e.effects || {});
    const named = effects.map((eff) => {
        const info = bot.registry && bot.registry.effects && bot.registry.effects[eff.id];
        return info ? `${info.name}${eff.amplifier > 0 ? ` ${eff.amplifier + 1}` : ''}` : null;
    }).filter(Boolean);
    if (named.length > 0) parts.push(`效果 ${named.join('、')}`);
    return parts.join('、');
}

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
    let damageTypes = options.damageTypes || null;

    const onEntityHurt = (entity, source) => {
        if (entity !== bot.entity) return;
        if (lastHurt && lastHurt.detailed && Date.now() - lastHurt.at <= cfg.hurtMatchMs) return; // damage_event 已經記得更清楚
        lastHurt = { at: Date.now(), source: source ? `被 ${entityName(source)} 打` : null };
    };
    const onDamageEvent = (packet) => {
        if (!bot.entity || packet.entityId !== bot.entity.id) return;
        lastHurt = { at: Date.now(), source: describeDamageEvent(packet, damageTypes, bot.entities || {}), detailed: true };
    };
    const onCodec = (packet) => {
        const names = readDamageTypes(packet && (packet.codec || packet.dimensionCodec));
        if (names) damageTypes = names;
    };
    const onHealth = () => {
        const health = bot.health;
        if (typeof health !== 'number') return;
        const now = Date.now();
        if (health < lastHealth) {
            const source = lastHurt && now - lastHurt.at <= cfg.hurtMatchMs ? lastHurt.source : null;
            damages.push({ at: now, from: lastHealth, to: health, food: bot.food, source, body: bodyState(bot) });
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
        console.log(`💀 [死亡] BOT 死了${last ? `（最後：${last}）` : ''}，${cfg.writeDelayMs / 1000} 秒後存現場記錄`);
    };

    bot.on('entityHurt', onEntityHurt);
    const client = bot._client;
    if (client && typeof client.on === 'function') {
        client.on('damage_event', onDamageEvent);
        client.on('registry_data', onCodec);
        client.on('login', onCodec);
    }
    bot.on('health', onHealth);
    bot.on('spawn', onSpawn);
    bot.on('death', onDeath);
    return {
        remove: () => {
            bot.removeListener('entityHurt', onEntityHurt);
            if (client && typeof client.removeListener === 'function') {
                client.removeListener('damage_event', onDamageEvent);
                client.removeListener('registry_data', onCodec);
                client.removeListener('login', onCodec);
            }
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
        : damages.map((d) => `  ${fmt(new Date(d.at))} 血量 ${round(d.from)} → ${round(d.to)}（-${round(d.from - d.to)}）${d.source ? `，${d.source}` : ''}，飽食度 ${d.food ?? '?'}${d.body ? `｜${d.body}` : ''}`);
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

module.exports = { installDeathLog, captureScene, describeDamageEvent, readDamageTypes, DEATH_CONFIG };
