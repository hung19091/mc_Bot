// 盔甲座／展示實體掃描（私訊 standscan [半徑]）：把 BOT 附近所有盔甲座、方塊／物品展示實體的資料存成 JSON，
// 用來分析別人用盔甲座拼的作品（例如頭上戴方塊、轉角度拼成的雕像）：每個的位置、面向、
// 頭身手腳各轉幾度、頭上手上戴什麼、隱形／縮小／有沒有底座。
// 只讀伺服器本來就會傳給客戶端的實體資料，不會動到任何東西。
const fs = require('fs');
const path = require('path');
const { zhName } = require('../core/itemNames');

const SCAN_CONFIG = {
    defaultRadius: 32,
    maxRadius: 96,       // 再遠伺服器通常不會傳實體過來
    folder: 'scans'      // 存在專案根目錄的這個資料夾（不進 git）
};

const ROOT = path.resolve(__dirname, '../..');
const DISPLAY_TYPES = new Set(['block_display', 'item_display', 'text_display']);
// 實體裝備格子：0 主手、1 副手、2 腳、3 腿、4 胸、5 頭
const SLOTS = { 0: 'mainHand', 1: 'offHand', 2: 'feet', 3: 'legs', 4: 'chest', 5: 'head' };
const POSES = ['head_pose', 'body_pose', 'left_arm_pose', 'right_arm_pose', 'left_leg_pose', 'right_leg_pose'];

const round = (n, digits = 2) => (typeof n === 'number' ? Number(n.toFixed(digits)) : n);
const toDeg = (rad) => round((rad * 180) / Math.PI, 1);

/** 照 minecraft-data 的 metadataKeys 把實體資料轉成 { 名稱: 值 }。 */
function namedMetadata(registry, entity) {
    const keys = (registry.entitiesByName[entity.name] || {}).metadataKeys || [];
    const result = {};
    for (const [index, value] of Object.entries(entity.metadata || {})) {
        if (value !== undefined && keys[index]) result[keys[index]] = value;
    }
    return result;
}

/** 旋轉角度（盔甲座姿勢）→ [x, y, z] 度。 */
const rotation = (value) => (value && typeof value === 'object' ? [round(value.pitch, 1), round(value.yaw, 1), round(value.roll, 1)] : null);
const vector = (value) => (value && typeof value === 'object' ? ['x', 'y', 'z', 'w'].filter((k) => k in value).map((k) => round(value[k], 3)) : null);
/** 實體資料裡的物品（協定原始格式 { present, itemId, itemCount }）→ 'name×數量'。 */
function slotItemText(registry, slot) {
    if (!slot || slot.present === false || slot.itemId === undefined || slot.itemId < 0) return null;
    const info = registry.items[slot.itemId];
    const name = info ? info.name : `item#${slot.itemId}`;
    return slot.itemCount > 1 ? `${name}×${slot.itemCount}` : name;
}
const itemText = (item) => (item ? (item.count > 1 ? `${item.name}×${item.count}` : item.name) : null);

/**
 * 一個實體轉成要存的資料；不是盔甲座／展示實體回傳 null。
 * @param {object} registry bot.registry
 * @param {object} entity mineflayer 的實體
 * @param {{x:number,y:number,z:number}} origin 掃描中心（存相對位置，方便看形狀）
 */
function describeEntity(registry, entity, origin) {
    if (entity.name !== 'armor_stand' && !DISPLAY_TYPES.has(entity.name)) return null;
    const meta = namedMetadata(registry, entity);
    const pos = entity.position;
    const shared = Number(meta.shared_flags) || 0;
    const record = {
        type: entity.name,
        id: entity.id,
        pos: [round(pos.x, 3), round(pos.y, 3), round(pos.z, 3)],
        rel: [round(pos.x - origin.x), round(pos.y - origin.y), round(pos.z - origin.z)],
        yaw: toDeg(entity.yaw),
        pitch: toDeg(entity.pitch)
    };
    if (shared & 0x20) record.invisible = true;
    if (shared & 0x40) record.glowing = true;
    if (meta.no_gravity) record.noGravity = true;
    if (meta.custom_name) record.name = typeof meta.custom_name === 'string' ? meta.custom_name : JSON.stringify(meta.custom_name);

    if (entity.name === 'armor_stand') {
        const flags = Number(meta.client_flags) || 0;
        if (flags & 0x01) record.small = true;
        if (flags & 0x04) record.arms = true;
        if (flags & 0x08) record.noBaseplate = true;
        if (flags & 0x10) record.marker = true;
        const equipment = {};
        (entity.equipment || []).forEach((item, slot) => {
            if (item && SLOTS[slot]) equipment[SLOTS[slot]] = itemText(item);
        });
        if (Object.keys(equipment).length > 0) record.equipment = equipment;
        const poses = {};
        for (const key of POSES) {
            const value = rotation(meta[key]);
            if (value) poses[key.replace('_pose', '')] = value;
        }
        if (Object.keys(poses).length > 0) record.pose = poses;
    } else {
        if (meta.block_state !== undefined) {
            const block = registry.blocksByStateId && registry.blocksByStateId[meta.block_state];
            record.block = block ? block.name : `state#${meta.block_state}`;
        }
        if (meta.item_stack) record.item = slotItemText(registry, meta.item_stack);
        if (meta.text) record.text = typeof meta.text === 'string' ? meta.text : JSON.stringify(meta.text);
        for (const key of ['translation', 'scale', 'left_rotation', 'right_rotation']) {
            const value = vector(meta[key]);
            if (value) record[key] = value;
        }
    }
    return record;
}

/** 這個盔甲座／展示實體「看得到的東西」：頭上的方塊、手上的物品、展示的方塊／物品。 */
function shownThings(record) {
    if (record.type === 'armor_stand') return Object.values(record.equipment || {}).map((text) => text.split('×')[0]);
    return [record.block, record.item].filter(Boolean).map((text) => text.split('×')[0]);
}

/** 掃描結果的摘要（回覆主人用）。 */
function summarize(records, radius) {
    if (records.length === 0) return `半徑 ${radius} 格內沒有盔甲座或展示實體`;
    const byType = {};
    for (const r of records) byType[r.type] = (byType[r.type] || 0) + 1;
    const things = {};
    for (const r of records) for (const name of shownThings(r)) things[name] = (things[name] || 0) + 1;
    const top = Object.entries(things).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const stands = records.filter((r) => r.type === 'armor_stand');
    const flags = [
        ['隱形', stands.filter((r) => r.invisible).length],
        ['縮小', stands.filter((r) => r.small).length],
        ['有轉姿勢', stands.filter((r) => r.pose && Object.values(r.pose).some((v) => v.some((n) => n !== 0))).length]
    ].filter(([, n]) => n > 0);
    const span = ['x', 'y', 'z'].map((axis, i) => {
        const values = records.map((r) => r.pos[i]);
        return `${axis} ${round(Math.max(...values) - Math.min(...values), 1)}`;
    });
    return `半徑 ${radius} 格內找到 ${records.length} 個（${Object.entries(byType).map(([t, n]) => `${t} ${n}`).join('、')}）`
        + (flags.length > 0 ? `；盔甲座：${flags.map(([label, n]) => `${label} ${n}`).join('、')}` : '')
        + (top.length > 0 ? `；用到：${top.map(([name, n]) => `${zhName(name)}×${n}`).join('、')}${Object.keys(things).length > top.length ? ` 等 ${Object.keys(things).length} 種` : ''}` : '')
        + `；範圍 ${span.join('、')} 格`;
}

/**
 * 掃描 BOT 附近，存檔，回傳回覆主人的說明。
 * @param {import('mineflayer').Bot} bot
 * @param {string} [args] 半徑
 * @returns {string}
 */
function scanStands(bot, args = '') {
    const asked = parseInt(String(args).trim(), 10);
    const radius = Math.min(SCAN_CONFIG.maxRadius, asked > 0 ? asked : SCAN_CONFIG.defaultRadius);
    const origin = bot.entity.position.floored();
    const records = Object.values(bot.entities)
        .filter((e) => e !== bot.entity && e.position && e.position.distanceTo(bot.entity.position) <= radius)
        .map((e) => describeEntity(bot.registry, e, origin))
        .filter(Boolean)
        .sort((a, b) => a.pos[1] - b.pos[1] || a.pos[0] - b.pos[0] || a.pos[2] - b.pos[2]);
    const summary = summarize(records, radius);
    if (records.length === 0) return `🔍 ${summary}`;

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const folder = path.join(ROOT, SCAN_CONFIG.folder);
    const file = path.join(folder, `standscan-${stamp}.json`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({
        scannedAt: new Date().toISOString(),
        version: bot.version,
        center: [origin.x, origin.y, origin.z],
        radius,
        summary,
        entities: records
    }, null, 2)}\n`, 'utf8');
    return `🔍 ${summary}。詳細資料存在 ${path.relative(ROOT, file)}`;
}

module.exports = { scanStands, describeEntity, summarize, namedMetadata, SCAN_CONFIG };
