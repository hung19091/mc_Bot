// 產生「拿掉某些方塊」的藍圖副本：例如音階盒交給 BOT 蓋，主人在遊戲裡投影這份副本，
// Litematica（或列印 MOD）就不會去放、去調那些方塊，不會把 BOT 調好的音弄亂。
//
// 做法：那些方塊在藍圖裡改成空氣（從方塊種類表拿掉、每格重新編號、重新打包），其他內容原封不動。
// 副本檔名 = 原檔名 + `_no_方塊名`；BOT 讀到這種副本的投影時會改讀原檔（見 originalSchematic）。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const nbt = require('prismarine-nbt');
const { bitsForPalette, toBigLongs, readPacked } = require('./litematic');

const MASK64 = (1n << 64n) - 1n;
const SUFFIX_PATTERN = /_no_[a-z0-9_]+$/;

/** 把一串值照 Litematica 的方式（可跨兩個 long）打包，回傳 NBT 用的 [高 32 位, 低 32 位]（有號）。 */
function packValues(values, bits) {
    const longs = new Array(Math.ceil(values.length * bits / 64)).fill(0n);
    const b = BigInt(bits);
    values.forEach((value, index) => {
        const bit = BigInt(index) * b;
        const li = Number(bit >> 6n);
        const off = bit & 63n;
        longs[li] = (longs[li] | (BigInt(value) << off)) & MASK64;
        if (off + b > 64n) longs[li + 1] |= BigInt(value) >> (64n - off);
    });
    return longs.map((v) => [Number(BigInt.asIntN(32, v >> 32n)), Number(BigInt.asIntN(32, v & 0xffffffffn))]);
}

function stripNamespace(name) {
    return String(name).replace(/^minecraft:/, '');
}

/** 副本的檔名：tokimeki.litematic + ['note_block'] → tokimeki_no_note_block.litematic */
function strippedFileName(file, blockNames) {
    const ext = path.extname(file);
    return path.join(path.dirname(file), `${path.basename(file, ext)}_no_${blockNames.join('_')}${ext}`);
}

/**
 * 副本對應的原檔（同資料夾、去掉 _no_… 的檔名）；不是副本或原檔不存在就回傳 null。
 * @param {string} file
 */
function originalSchematic(file) {
    if (!file) return null;
    const ext = path.extname(file);
    const base = path.basename(file, ext);
    if (!SUFFIX_PATTERN.test(base)) return null;
    // 檔名本身可能也有底線：從最後一個 _no_ 開始往前試，找到存在的原檔
    let index = base.lastIndexOf('_no_');
    while (index > 0) {
        const candidate = path.join(path.dirname(file), base.slice(0, index) + ext);
        if (fs.existsSync(candidate)) return candidate;
        index = base.lastIndexOf('_no_', index - 1);
    }
    return null;
}

/** 改一個區域：blockNames 的格子改成空氣。回傳拿掉了幾格。 */
function stripRegion(region, removeSet) {
    const paletteTag = region.BlockStatePalette;
    const entries = paletteTag.value.value;
    const size = region.Size.value;
    const volume = Math.abs(size.x.value * size.y.value * size.z.value);
    const oldBits = bitsForPalette(entries.length);
    const longs = toBigLongs(region.BlockStates.value);

    const removed = entries.map((entry) => removeSet.has(stripNamespace(entry.Name.value)));
    if (!removed.some(Boolean)) return 0;

    // 新的種類表：拿掉要刪的；一定要有空氣（Litematica 的空氣通常在第 0 個）
    const kept = entries.filter((_, i) => !removed[i]);
    let airIndex = kept.findIndex((entry) => stripNamespace(entry.Name.value) === 'air');
    if (airIndex < 0) {
        kept.unshift({ Name: nbt.string('minecraft:air') });
        airIndex = 0;
    }
    // 舊編號 → 新編號（照 kept 的順序；被拿掉的變成空氣）
    const remap = entries.map((entry, i) => (removed[i] ? airIndex : kept.indexOf(entry)));

    let count = 0;
    const values = new Array(volume);
    for (let i = 0; i < volume; i++) {
        const old = readPacked(longs, oldBits, i);
        if (removed[old]) count += 1;
        values[i] = remap[old];
    }
    paletteTag.value.value = kept;
    region.BlockStates.value = packValues(values, bitsForPalette(kept.length));
    return count;
}

/**
 * 讀 input、把 blockNames 改成空氣、寫到 output（gzip 的 NBT，跟 Litematica 存的一樣）。
 * @param {string} input
 * @param {string[]} blockNames 例如 ['note_block']（不用寫 minecraft:）
 * @param {string} [output] 沒給就用 strippedFileName
 * @returns {Promise<{output: string, removed: number, regions: number}>}
 */
async function writeStrippedSchematic(input, blockNames, output = strippedFileName(input, blockNames)) {
    const { parsed, type } = await nbt.parse(fs.readFileSync(input));
    const removeSet = new Set(blockNames.map(stripNamespace));
    const regions = Object.values(parsed.value.Regions.value);
    let removed = 0;
    for (const tag of regions) removed += stripRegion(tag.value, removeSet);

    const meta = parsed.value.Metadata && parsed.value.Metadata.value;
    if (meta) {
        if (meta.TotalBlocks && typeof meta.TotalBlocks.value === 'number') meta.TotalBlocks.value = Math.max(0, meta.TotalBlocks.value - removed);
        if (meta.Name && typeof meta.Name.value === 'string') meta.Name.value = `${meta.Name.value}（不含 ${blockNames.join('、')}）`;
        if (meta.TimeModified && Array.isArray(meta.TimeModified.value)) {
            const now = BigInt(Date.now());
            meta.TimeModified.value = [Number(BigInt.asIntN(32, now >> 32n)), Number(BigInt.asIntN(32, now & 0xffffffffn))];
        }
    }
    fs.writeFileSync(output, zlib.gzipSync(nbt.writeUncompressed(parsed, type)));
    return { output, removed, regions: regions.length };
}

module.exports = { writeStrippedSchematic, strippedFileName, originalSchematic, packValues };
