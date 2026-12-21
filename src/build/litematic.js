// 讀 Litematica 的 .litematic 藍圖檔：每個區域的位置、大小、方塊種類表，以及每一格是哪一種方塊。
// 只負責「檔案裡寫了什麼」；換算成世界座標在 placement.js。
const fs = require('fs');
const nbt = require('prismarine-nbt');

/** 方塊種類表有 n 種時，每格用幾個 bit 存（Litematica 最少 2 bit）。 */
function bitsForPalette(n) {
    return Math.max(2, Math.ceil(Math.log2(Math.max(n, 1))));
}

/** NBT 的 long 讀出來是 [高 32 位, 低 32 位]（有號整數），轉成無號 BigInt。 */
function toBigLongs(pairs) {
    return pairs.map(([hi, lo]) => (BigInt.asUintN(32, BigInt(hi)) << 32n) | BigInt.asUintN(32, BigInt(lo)));
}

/**
 * 從緊密排列的 long 陣列取出第 index 格的值。Litematica 的格子可以跨兩個 long（和原版區塊格式不同）。
 * @param {bigint[]} longs
 * @param {number} bits
 * @param {number} index
 */
function readPacked(longs, bits, index) {
    const bitIndex = BigInt(index) * BigInt(bits);
    const longIndex = Number(bitIndex >> 6n);
    const offset = bitIndex & 63n;
    const mask = (1n << BigInt(bits)) - 1n;
    let value = longs[longIndex] >> offset;
    if (offset + BigInt(bits) > 64n) value |= longs[longIndex + 1] << (64n - offset);
    return Number(value & mask);
}

function stripNamespace(name) {
    return String(name).replace(/^minecraft:/, '');
}

/**
 * 讀藍圖檔。
 * @param {string} file
 * @returns {Promise<{name: string, author: string, regions: Region[]}>}
 * @typedef {{name: string, position: {x,y,z}, size: {x,y,z}, palette: {name: string, props: Object<string,string>}[], bits: number, longs: bigint[]}} Region
 */
async function readLitematic(file) {
    const { parsed } = await nbt.parse(fs.readFileSync(file));
    const root = parsed.value;
    const meta = root.Metadata ? nbt.simplify(root.Metadata) : {};
    const regions = Object.entries(root.Regions.value).map(([name, tag]) => {
        const region = tag.value;
        const palette = nbt.simplify(region.BlockStatePalette).map((entry) => ({
            name: stripNamespace(entry.Name),
            props: Object.fromEntries(Object.entries(entry.Properties || {}).map(([key, value]) => [key, String(value)]))
        }));
        return {
            name,
            position: nbt.simplify(region.Position),
            size: nbt.simplify(region.Size),
            palette,
            bits: bitsForPalette(palette.length),
            longs: toBigLongs(region.BlockStates.value)
        };
    });
    return { name: meta.Name || '', author: meta.Author || '', regions };
}

/**
 * 依序走過區域裡的每一格。x、y、z 從區域的最小角算起（0 ~ 大小−1）。
 * @param {Region} region
 * @param {(x: number, y: number, z: number, state: {name: string, props: Object}) => void} visit
 */
function forEachBlock(region, visit) {
    const sx = Math.abs(region.size.x);
    const sy = Math.abs(region.size.y);
    const sz = Math.abs(region.size.z);
    for (let y = 0; y < sy; y++) {
        for (let z = 0; z < sz; z++) {
            for (let x = 0; x < sx; x++) {
                const index = (y * sz + z) * sx + x;
                visit(x, y, z, region.palette[readPacked(region.longs, region.bits, index)]);
            }
        }
    }
}

module.exports = { readLitematic, forEachBlock, readPacked, bitsForPalette, toBigLongs };
