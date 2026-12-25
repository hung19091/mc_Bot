// 藍圖畫布：在記憶體裡擺方塊，最後存成 Litematica 的 .litematic。
// 座標：x 往東、y 往上、z 往南；建築正面一律朝南（z 大的那邊）。
// 樓梯轉角、柵欄／玻璃片的連接由 finish() 照原版規則算好，投影才不會顯示「狀態不對」。
const fs = require('fs');
const zlib = require('zlib');
const nbt = require('prismarine-nbt');
const { bitsForPalette } = require('../../src/build/litematic');
const { packValues } = require('../../src/build/litematicEdit');

const DATA_VERSION = 4671; // 1.21.11
const DIR = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
const CCW = { north: 'west', west: 'south', south: 'east', east: 'north' };

const isStairs = (b) => Boolean(b) && b.name.endsWith('_stairs');
const isFence = (b) => Boolean(b) && b.name.endsWith('_fence');
const isPane = (b) => Boolean(b) && b.name.endsWith('_pane');
const NOT_FULL = /_(stairs|slab|fence|pane|door|carpet|leaves)$|lantern$|^(ladder|potted_.*|.*_torch|torch)$/;
const isFull = (b) => Boolean(b) && (b.name === 'sea_lantern' || !NOT_FULL.test(b.name));

class Canvas {
    constructor() { this.blocks = new Map(); }

    set(x, y, z, name, props = {}) { this.blocks.set(`${x},${y},${z}`, { x, y, z, name, props: { ...props } }); }
    get(x, y, z) { return this.blocks.get(`${x},${y},${z}`) || null; }
    clear(x, y, z) { this.blocks.delete(`${x},${y},${z}`); }

    /** 長方體；name 可以是函式 (x, y, z) => 名稱（回傳 null 不放）。 */
    fill(x1, y1, z1, x2, y2, z2, name, props) {
        for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) {
            const id = typeof name === 'function' ? name(x, y, z) : name;
            if (id) this.set(x, y, z, id, props);
        }
    }

    /** 一層的長方形外框；visit(x, z, side, corner)，side 是朝外的方向，角落算在南北邊。 */
    ring(x1, z1, x2, z2, visit) {
        for (let x = x1; x <= x2; x++) {
            const corner = x === x1 || x === x2;
            visit(x, z1, 'north', corner);
            if (z2 !== z1) visit(x, z2, 'south', corner);
        }
        for (let z = z1 + 1; z < z2; z++) {
            visit(x1, z, 'west', false);
            if (x2 !== x1) visit(x2, z, 'east', false);
        }
    }

    stairs(x, y, z, name, facing, half = 'bottom') { this.set(x, y, z, name, { facing, half, shape: 'straight', waterlogged: 'false' }); }
    slab(x, y, z, name, type = 'bottom') { this.set(x, y, z, name, { type, waterlogged: 'false' }); }
    lantern(x, y, z, hanging) { this.set(x, y, z, 'lantern', { hanging: String(hanging), waterlogged: 'false' }); }
    door(x, y, z, name, facing, hinge) {
        for (const [dy, half] of [[0, 'lower'], [1, 'upper']]) this.set(x, y + dy, z, name, { facing, half, hinge, open: 'false', powered: 'false' });
    }

    stairShape(b) {
        const { facing, half } = b.props;
        const at = (dir) => this.get(b.x + DIR[dir][0], b.y, b.z + DIR[dir][1]);
        const turns = (o) => isStairs(o) && o.props.half === half && o.props.facing !== facing && o.props.facing !== OPPOSITE[facing];
        const free = (dir) => { const o = at(dir); return !isStairs(o) || o.props.facing !== facing || o.props.half !== half; };
        const back = at(facing);
        if (turns(back) && free(OPPOSITE[back.props.facing])) return back.props.facing === CCW[facing] ? 'outer_left' : 'outer_right';
        const front = at(OPPOSITE[facing]);
        if (turns(front) && free(front.props.facing)) return front.props.facing === CCW[facing] ? 'inner_left' : 'inner_right';
        return 'straight';
    }

    /** 被壓住的草地換成泥土，算好樓梯轉角與柵欄、玻璃片的連接。 */
    finish() {
        const all = [...this.blocks.values()];
        // 上面壓著方塊的草地會變泥土，直接用泥土
        for (const b of all) {
            const above = b.name === 'grass_block' && this.get(b.x, b.y + 1, b.z);
            if (above && (isFull(above) || above.props.type === 'bottom' || (isStairs(above) && above.props.half === 'bottom'))) Object.assign(b, { name: 'dirt', props: {} });
        }
        all.filter(isStairs).forEach((b) => { b.shape = this.stairShape(b); });
        all.filter(isStairs).forEach((b) => { b.props.shape = b.shape; delete b.shape; });
        for (const b of all) {
            if (!isFence(b) && !isPane(b)) continue;
            for (const [dir, [dx, dz]] of Object.entries(DIR)) {
                const o = this.get(b.x + dx, b.y, b.z + dz);
                const stairBack = isStairs(o) && o.props.facing === OPPOSITE[dir] && !o.props.shape.startsWith('outer');
                b.props[dir] = String(isFull(o) || stairBack || (isFence(b) ? isFence(o) : isPane(o)));
            }
            b.props.waterlogged = 'false';
        }
        return this;
    }

    /** 找出放不住的東西（燈籠、梯子、門、地毯、盆栽沒有靠著方塊）。 */
    problems() {
        const out = [];
        for (const b of this.blocks.values()) {
            const above = this.get(b.x, b.y + 1, b.z);
            const below = this.get(b.x, b.y - 1, b.z);
            const topOk = isFull(below) || isFence(below) || (below && below.props.type === 'top');
            let ok = true;
            if (b.name === 'lantern') {
                ok = b.props.hanging === 'true'
                    ? isFull(above) || isFence(above) || Boolean(above && (above.props.type === 'bottom' || above.props.half === 'bottom'))
                    : topOk;
            } else if (b.name === 'ladder') {
                const [dx, dz] = DIR[OPPOSITE[b.props.facing]];
                ok = isFull(this.get(b.x + dx, b.y, b.z + dz));
            } else if (b.name.endsWith('_door')) ok = b.props.half === 'upper' ? Boolean(below) && below.name === b.name : isFull(below);
            else if (/_carpet$|^potted_/.test(b.name)) ok = Boolean(below);
            if (!ok) out.push(`${b.name} @ ${b.x},${b.y},${b.z}`);
        }
        return out;
    }

    bounds() {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const b of this.blocks.values()) [b.x, b.y, b.z].forEach((v, i) => { min[i] = Math.min(min[i], v); max[i] = Math.max(max[i], v); });
        return { min, max, size: max.map((v, i) => v - min[i] + 1) };
    }

    save(file, title, description) {
        const { min, size: [sx, sy, sz] } = this.bounds();
        const palette = [{ Name: nbt.string('minecraft:air') }];
        const index = new Map();
        const values = new Array(sx * sy * sz).fill(0);
        for (const b of this.blocks.values()) {
            const keys = Object.keys(b.props).sort();
            const key = b.name + JSON.stringify(keys.map((k) => [k, b.props[k]]));
            if (!index.has(key)) {
                index.set(key, palette.length);
                const entry = { Name: nbt.string(`minecraft:${b.name}`) };
                if (keys.length) entry.Properties = nbt.comp(Object.fromEntries(keys.map((k) => [k, nbt.string(String(b.props[k]))])));
                palette.push(entry);
            }
            values[((b.y - min[1]) * sz + (b.z - min[2])) * sx + (b.x - min[0])] = index.get(key);
        }
        const vec = (x, y, z) => nbt.comp({ x: nbt.int(x), y: nbt.int(y), z: nbt.int(z) });
        const empty = () => ({ type: 'list', value: { type: 'end', value: [] } });
        const now = BigInt(Date.now());
        const time = () => ({ type: 'long', value: [Number(BigInt.asIntN(32, now >> 32n)), Number(BigInt.asIntN(32, now))] });
        const root = nbt.comp({
            MinecraftDataVersion: nbt.int(DATA_VERSION), Version: nbt.int(7), SubVersion: nbt.int(1),
            Metadata: nbt.comp({
                Name: nbt.string(title), Author: nbt.string('Claude'), Description: nbt.string(description),
                TimeCreated: time(), TimeModified: time(), EnclosingSize: vec(sx, sy, sz),
                RegionCount: nbt.int(1), TotalBlocks: nbt.int(this.blocks.size), TotalVolume: nbt.int(sx * sy * sz)
            }),
            Regions: nbt.comp({
                [title]: nbt.comp({
                    Position: vec(0, 0, 0), Size: vec(sx, sy, sz),
                    BlockStatePalette: nbt.list(nbt.comp(palette)),
                    BlockStates: { type: 'longArray', value: packValues(values, bitsForPalette(palette.length)) },
                    PendingBlockTicks: empty(), PendingFluidTicks: empty(), TileEntities: empty(), Entities: empty()
                })
            })
        });
        fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed({ ...root, name: '' }, 'big')));
    }
}

module.exports = { Canvas, OPPOSITE };
