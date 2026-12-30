// 讀 Litematica 存在電腦裡的「投影擺在哪」（config/litematica/litematica_伺服器_dim_維度.json），
// 換算藍圖每一格的世界座標。你在遊戲裡看到投影在哪，BOT 就蓋在哪。
//
// 注意：Litematica 只在離開伺服器或換維度時才寫入這個檔案，在遊戲裡移動投影後要先離開一次，BOT 才讀得到新位置。
const fs = require('fs');
const path = require('path');
const { originalSchematic } = require('./litematicEdit');

const AIR_NAMES = new Set(['air', 'cave_air', 'void_air']);

// 原版結構的旋轉與鏡像（Litematica 用同一套）：先鏡像再旋轉
function transformPos({ x, y, z }, mirror = 'NONE', rotation = 'NONE') {
    if (mirror === 'LEFT_RIGHT') z = -z;
    else if (mirror === 'FRONT_BACK') x = -x;
    switch (rotation) {
        case 'CLOCKWISE_90': return { x: -z, y, z: x };
        case 'CLOCKWISE_180': return { x: -x, y, z: -z };
        case 'COUNTERCLOCKWISE_90': return { x: z, y, z: -x };
        default: return { x, y, z };
    }
}

/**
 * 藍圖區域裡的一格（從最小角算起）換成世界座標。
 * 世界座標 = 擺放原點 + 主旋轉(子區域位置) + 主旋轉(子旋轉(這格相對子區域位置的偏移))
 * 子區域位置是當初框選的第一個角，大小可以是負的（往負方向框），所以最小角不一定就是子區域位置。
 */
function toWorldPos(local, region, main, sub) {
    const minOffset = {
        x: region.size.x < 0 ? region.size.x + 1 : 0,
        y: region.size.y < 0 ? region.size.y + 1 : 0,
        z: region.size.z < 0 ? region.size.z + 1 : 0
    };
    const rel = transformPos(
        transformPos({ x: minOffset.x + local.x, y: minOffset.y + local.y, z: minOffset.z + local.z }, sub.mirror, sub.rotation),
        main.mirror, main.rotation
    );
    const base = transformPos(sub.pos, main.mirror, main.rotation);
    return {
        x: main.origin[0] + base.x + rel.x,
        y: main.origin[1] + base.y + rel.y,
        z: main.origin[2] + base.z + rel.z
    };
}

/** 檔名 litematica_jp.mcfallout.net_dim_minecraft_the_end.json → the_end */
function dimensionFromFile(file, world) {
    const prefix = `litematica_${world}_dim_`;
    const base = path.basename(file, '.json');
    if (!base.startsWith(prefix)) return null;
    return base.slice(prefix.length).replace(/^minecraft_/, '');
}

/**
 * 列出這個伺服器所有維度裡的投影。
 * @param {string} configDir .minecraft/config/litematica
 * @param {string} world Litematica 檔名裡的伺服器名稱，例如 jp.mcfallout.net
 */
function listPlacements(configDir, world) {
    const result = [];
    for (const name of fs.readdirSync(configDir)) {
        const file = path.join(configDir, name);
        const dimension = dimensionFromFile(file, world);
        if (!dimension) continue;
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        const placements = (json.placements && json.placements.placements) || [];
        const savedAt = fs.statSync(file).mtime;
        for (const p of placements) {
            result.push({
                file,
                savedAt,
                dimension,
                schematic: p.schematic,
                origin: p.origin,
                rotation: p.rotation || 'NONE',
                mirror: p.mirror || 'NONE',
                enabled: p.enabled !== false,
                subs: (p.placements || []).map((s) => ({
                    name: s.name,
                    pos: { x: s.placement.pos[0], y: s.placement.pos[1], z: s.placement.pos[2] },
                    rotation: s.placement.rotation || 'NONE',
                    mirror: s.placement.mirror || 'NONE',
                    enabled: s.placement.enabled !== false
                }))
            });
        }
    }
    return result;
}

/**
 * 挑一個投影：有關鍵字就找藍圖檔名含關鍵字的，沒有就找「開著的」那一個。
 * 符合的不只一個時，只有一個在 preferDimension（BOT 現在所在的維度）就選它。
 * @returns {{placement: any|null, reason?: string, candidates?: any[]}} candidates：不只一個符合時的那幾個（呼叫端可以再挑）
 */
function pickPlacement(placements, keyword = '', preferDimension = '') {
    const fileName = (p) => path.basename(p.schematic || '');
    let candidates = keyword
        ? placements.filter((p) => fileName(p).toLowerCase().includes(keyword.toLowerCase()))
        : placements.filter((p) => p.enabled);
    if (candidates.length > 1 && keyword) {
        const enabled = candidates.filter((p) => p.enabled);
        if (enabled.length > 0) candidates = enabled;
    }
    // 原檔和「拿掉音階盒的副本」擺在同一個位置：對 BOT 來說是同一份藍圖（副本會改讀原檔）
    const target = (p) => [originalSchematic(p.schematic) || p.schematic, p.dimension, (p.origin || []).join(','), p.rotation, p.mirror].join('|');
    if (candidates.length > 1 && new Set(candidates.map(target)).size === 1) candidates = [candidates[0]];
    if (candidates.length > 1 && preferDimension) {
        const here = candidates.filter((p) => p.dimension === String(preferDimension).replace(/^minecraft:/, ''));
        if (here.length === 1) candidates = here;
    }
    if (candidates.length === 1) return { placement: candidates[0] };
    const names = placements.map((p) => `${fileName(p)}${p.enabled ? '' : '(關)'}@${p.dimension}`).join('、') || '沒有';
    if (candidates.length === 0) {
        return { placement: null, reason: keyword ? `找不到檔名含「${keyword}」的投影。目前的投影：${names}` : `沒有開著的投影。目前的投影：${names}` };
    }
    return { placement: null, candidates, reason: `有 ${candidates.length} 個投影${keyword ? '符合' : '開著'}，請私訊 bp load 檔名裡的字 指定（之後會記住），例：bp load ${path.basename(fileName(candidates[0]), '.litematic')}。目前的投影：${names}` };
}

module.exports = { AIR_NAMES, transformPos, toWorldPos, listPlacements, pickPlacement, dimensionFromFile };
