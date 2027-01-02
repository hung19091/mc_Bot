// 藍圖：讀 .litematic、換算世界座標、挑投影、跟現場比對。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const nbt = require('prismarine-nbt');
const { Vec3 } = require('vec3');
const { readLitematic, forEachBlock, readPacked, bitsForPalette, toBigLongs } = require('./litematic');
const { transformPos, toWorldPos, pickPlacement, dimensionFromFile } = require('./placement');
const { expandBlueprint } = require('./blueprint');
const { surveyNoteBlocks, surveyAlignment } = require('./survey');

/** 把一串值照 Litematica 的方式（可跨 long）塞進 long 陣列，回傳 NBT 用的 [hi, lo]。 */
function packValues(values, bits) {
    const longs = new Array(Math.ceil(values.length * bits / 64)).fill(0n);
    values.forEach((value, index) => {
        const bit = BigInt(index * bits);
        const li = Number(bit >> 6n);
        const off = bit & 63n;
        longs[li] |= (BigInt(value) << off) & ((1n << 64n) - 1n);
        if (off + BigInt(bits) > 64n) longs[li + 1] |= BigInt(value) >> (64n - off);
    });
    return longs.map((v) => [Number(BigInt.asIntN(32, v >> 32n)), Number(BigInt.asIntN(32, v & 0xffffffffn))]);
}

test('讀緊密排列的值：跨兩個 long 的格子也讀得對', () => {
    const bits = 5;
    const values = Array.from({ length: 40 }, (_, i) => (i * 7) % 32);
    const longs = toBigLongs(packValues(values, bits));
    values.forEach((value, i) => assert.strictEqual(readPacked(longs, bits, i), value));
    assert.strictEqual(bitsForPalette(2), 2);
    assert.strictEqual(bitsForPalette(116), 7);
});

test('讀 .litematic 檔：區域、方塊種類、每一格', async () => {
    const palette = [{ Name: 'minecraft:air' }, { Name: 'minecraft:glass' }, { Name: 'minecraft:note_block', Properties: { instrument: 'hat', note: '12', powered: 'false' } }];
    const cells = [1, 0, 0, 2]; // (x,y,z) = (0,0,0) 玻璃、(0,1,0) 音階盒；大小 2×2×1，順序 x 最快、再 z、再 y
    const root = nbt.comp({
        Version: nbt.int(7),
        Metadata: nbt.comp({ Name: nbt.string('測試'), Author: nbt.string('HIRO') }),
        Regions: nbt.comp({
            R: nbt.comp({
                Position: nbt.comp({ x: nbt.int(0), y: nbt.int(0), z: nbt.int(0) }),
                Size: nbt.comp({ x: nbt.int(2), y: nbt.int(2), z: nbt.int(1) }),
                BlockStatePalette: {
                    type: 'list',
                    value: {
                        type: 'compound',
                        value: palette.map((p) => ({
                            Name: nbt.string(p.Name),
                            ...(p.Properties ? { Properties: nbt.comp(Object.fromEntries(Object.entries(p.Properties).map(([k, v]) => [k, nbt.string(v)]))) } : {})
                        }))
                    }
                },
                BlockStates: { type: 'longArray', value: packValues(cells, 2) }
            })
        })
    }, '');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lite-')), 't.litematic');
    fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(root)));

    const schematic = await readLitematic(file);
    assert.strictEqual(schematic.name, '測試');
    const seen = [];
    forEachBlock(schematic.regions[0], (x, y, z, state) => seen.push(`${x},${y},${z}=${state.name}`));
    assert.deepStrictEqual(seen, ['0,0,0=glass', '1,0,0=air', '0,1,0=air', '1,1,0=note_block']);
    const note = schematic.regions[0].palette[2];
    assert.deepStrictEqual(note.props, { instrument: 'hat', note: '12', powered: 'false' });
});

test('旋轉與鏡像：照原版規則', () => {
    const p = { x: 1, y: 2, z: 3 };
    assert.deepStrictEqual(transformPos(p), p);
    assert.deepStrictEqual(transformPos(p, 'NONE', 'CLOCKWISE_90'), { x: -3, y: 2, z: 1 });
    assert.deepStrictEqual(transformPos(p, 'NONE', 'CLOCKWISE_180'), { x: -1, y: 2, z: -3 });
    assert.deepStrictEqual(transformPos(p, 'NONE', 'COUNTERCLOCKWISE_90'), { x: 3, y: 2, z: -1 });
    assert.deepStrictEqual(transformPos(p, 'LEFT_RIGHT', 'NONE'), { x: 1, y: 2, z: -3 });
    assert.deepStrictEqual(transformPos(p, 'FRONT_BACK', 'NONE'), { x: -1, y: 2, z: 3 });
});

test('世界座標：大小是負的區域（往負方向框選）最小角在子區域位置的負方向', () => {
    const main = { origin: [-2021, 64, 4562], rotation: 'NONE', mirror: 'NONE' };
    const region = { size: { x: -11, y: 4, z: -11 } };
    const sub = { pos: { x: 10, y: 0, z: 10 }, rotation: 'NONE', mirror: 'NONE' };
    assert.deepStrictEqual(toWorldPos({ x: 0, y: 0, z: 0 }, region, main, sub), { x: -2021, y: 64, z: 4562 });
    assert.deepStrictEqual(toWorldPos({ x: 10, y: 3, z: 10 }, region, main, sub), { x: -2011, y: 67, z: 4572 });

    const rotated = { ...main, origin: [0, 0, 0], rotation: 'CLOCKWISE_90' };
    const plain = { size: { x: 3, y: 1, z: 1 } };
    const at = { pos: { x: 0, y: 0, z: 0 }, rotation: 'NONE', mirror: 'NONE' };
    assert.deepStrictEqual(toWorldPos({ x: 2, y: 0, z: 0 }, plain, rotated, at), { x: 0, y: 0, z: 2 });
});

test('挑投影：沒關鍵字選開著的那個；多個符合要求指定', () => {
    const list = [
        { schematic: 'C:\\a\\farm.litematic', enabled: false, dimension: 'overworld' },
        { schematic: 'C:\\a\\song.litematic', enabled: true, dimension: 'the_end' }
    ];
    assert.strictEqual(pickPlacement(list).placement, list[1]);
    assert.strictEqual(pickPlacement(list, 'FARM').placement, list[0]);
    assert.match(pickPlacement(list, 'xyz').reason, /找不到/);
    assert.match(pickPlacement([{ ...list[1], origin: [0, 0, 0] }, { ...list[1], origin: [5, 0, 0] }]).reason, /2 個投影開著/); // 同一份擺兩處
    assert.strictEqual(dimensionFromFile('x/litematica_jp.mcfallout.net_dim_minecraft_the_end.json', 'jp.mcfallout.net'), 'the_end');
    assert.strictEqual(dimensionFromFile('x/litematica_jp.mcfallout.net.json', 'jp.mcfallout.net'), null);
});

test('現場比對：音階盒分成正確、要調音、可以放、底下沒蓋、樂器不對、被佔住、沒載入', () => {
    const placement = { origin: [0, 0, 0], rotation: 'NONE', mirror: 'NONE', subs: [] };
    const glass = { name: 'glass', props: {} };
    const note = (n) => ({ name: 'note_block', props: { instrument: 'hat', note: String(n), powered: 'false' } });
    // 7 欄，每欄 y=0 玻璃、y=1 音階盒（音高 = 欄號）
    const palette = [{ name: 'air', props: {} }, glass, ...Array.from({ length: 7 }, (_, i) => note(i))];
    const blocks = [];
    for (let x = 0; x < 7; x++) blocks.push({ x, y: 0, z: 0, p: 1 }, { x, y: 1, z: 0, p: 2 + x });
    const region = {
        name: 'R', position: { x: 0, y: 0, z: 0 }, size: { x: 7, y: 2, z: 1 }, palette,
        bits: bitsForPalette(palette.length), longs: null
    };
    const values = new Array(14).fill(0);
    for (const b of blocks) values[(b.y * 1 + b.z) * 7 + b.x] = b.p;
    region.longs = toBigLongs(packValues(values, region.bits));
    const expanded = expandBlueprint({ regions: [region] }, placement);
    const bp = { ...expanded, at: (x, y, z) => expanded.blocks.get(`${x},${y},${z}`) || null };

    const noteAt = (instrument, n) => ({ name: 'note_block', getProperties: () => ({ instrument, note: n, powered: false }) });
    const world = {
        '0,1,0': noteAt('hat', 0),        // 正確
        '1,1,0': noteAt('hat', 9),        // 要調音
        '2,1,0': { name: 'air' },         // 可以放
        '3,1,0': { name: 'air' }, '3,0,0': { name: 'air' }, // 懸空（底下沒蓋）
        '4,1,0': noteAt('bass', 4),       // 樂器不對
        '5,1,0': { name: 'stone' }        // 被佔住
        // 6 欄：沒載入
    };
    const bot = {
        blockAt(pos) {
            const key = `${pos.x},${pos.y},${pos.z}`;
            if (world[key]) return world[key];
            if (pos.x === 6) return null;
            return pos.y === 0 ? { name: 'glass' } : null;
        }
    };
    const s = surveyNoteBlocks(bot, bp);
    const xs = (list) => list.map((t) => t.pos.x);
    assert.strictEqual(s.total, 7);
    assert.deepStrictEqual(xs(s.ok), [0]);
    assert.deepStrictEqual(xs(s.retune), [1]);
    assert.deepStrictEqual(xs(s.placeable), [2]);
    assert.deepStrictEqual(xs(s.floating), [3]);
    assert.deepStrictEqual(xs(s.noBase), []);
    assert.deepStrictEqual(xs(s.wrongInstrument), [4]);
    assert.deepStrictEqual(xs(s.blocked), [5]);
    assert.deepStrictEqual(xs(s.unloaded), [6]);

    const a = surveyAlignment(bot, bp);
    assert.strictEqual(a.unloaded, 2);
    assert.strictEqual(a.checked, 12);
});

test('懸空的音階盒：底下沒蓋時樂器暫時不對不算錯，只看音高；底下是別的方塊才算放不了', () => {
    const target = (x, note) => ({ pos: new Vec3(x, 1, 0), name: 'note_block', props: { instrument: 'banjo', note: String(note), powered: 'false' } });
    const blocks = new Map([[`0,1,0`, target(0, 7)], [`1,1,0`, target(1, 7)], [`2,1,0`, target(2, 7)]]);
    const bp = { blocks, at: (x, y, z) => blocks.get(`${x},${y},${z}`) || (y === 0 ? { name: 'hay_block' } : null) };
    const world = {
        '0,1,0': { name: 'note_block', getProperties: () => ({ instrument: 'harp', note: 7 }) }, // 懸空、音高對
        '1,1,0': { name: 'note_block', getProperties: () => ({ instrument: 'harp', note: 3 }) }, // 懸空、音高不對
        '2,1,0': { name: 'air' }, '2,0,0': { name: 'dirt' }                                   // 底下是別的方塊
    };
    const bot = { blockAt: (pos) => world[`${pos.x},${pos.y},${pos.z}`] || { name: 'air' } };
    const s = surveyNoteBlocks(bot, bp);
    assert.deepStrictEqual(s.ok.map((t) => t.pos.x), [0]);
    assert.deepStrictEqual(s.retune.map((t) => t.pos.x), [1]);
    assert.deepStrictEqual(s.noBase.map((t) => t.pos.x), [2]);
    assert.strictEqual(s.wrongInstrument.length, 0);
});

// ---------- 拿掉音階盒的藍圖副本 ----------

const { writeStrippedSchematic, originalSchematic, strippedFileName } = require('./litematicEdit');

/** 寫一個測試用的 .litematic：palette 是方塊種類（可帶屬性），cells 是每格的種類編號。 */
function writeTestSchematic(file, palette, cells, size) {
    const bits = bitsForPalette(palette.length);
    const root = nbt.comp({
        Version: nbt.int(6),
        Metadata: nbt.comp({ Name: nbt.string('測試'), Author: nbt.string('HIRO'), TotalBlocks: nbt.int(cells.filter((c) => palette[c].Name !== 'minecraft:air').length) }),
        Regions: nbt.comp({
            R: nbt.comp({
                Position: nbt.comp({ x: nbt.int(0), y: nbt.int(0), z: nbt.int(0) }),
                Size: nbt.comp({ x: nbt.int(size.x), y: nbt.int(size.y), z: nbt.int(size.z) }),
                BlockStatePalette: {
                    type: 'list',
                    value: {
                        type: 'compound',
                        value: palette.map((p) => ({
                            Name: nbt.string(p.Name),
                            ...(p.Properties ? { Properties: nbt.comp(Object.fromEntries(Object.entries(p.Properties).map(([k, v]) => [k, nbt.string(v)]))) } : {})
                        }))
                    }
                },
                BlockStates: { type: 'longArray', value: packValues(cells, bits) },
                TileEntities: { type: 'list', value: { type: 'end', value: [] } }
            })
        })
    }, '');
    fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(root)));
}

test('藍圖副本：音階盒改成空氣，其他方塊、位置原封不動；種類變少時重新打包', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-'));
    const file = path.join(dir, 'song_box.litematic');
    // 5 種 → 3 bit；拿掉 2 種音階盒後剩 3 種 → 2 bit。100 格讓格子跨 long
    const palette = [
        { Name: 'minecraft:air' },
        { Name: 'minecraft:note_block', Properties: { instrument: 'hat', note: '3', powered: 'false' } },
        { Name: 'minecraft:stone' },
        { Name: 'minecraft:note_block', Properties: { instrument: 'harp', note: '7', powered: 'false' } },
        { Name: 'minecraft:redstone_wire', Properties: { power: '0' } }
    ];
    const size = { x: 5, y: 4, z: 5 };
    const cells = Array.from({ length: 100 }, (_, i) => (i * 7 + 3) % 5);
    writeTestSchematic(file, palette, cells, size);

    const result = await writeStrippedSchematic(file, ['note_block']);
    assert.strictEqual(result.output, path.join(dir, 'song_box_no_note_block.litematic'));
    assert.strictEqual(result.output, strippedFileName(file, ['note_block']));
    assert.strictEqual(result.removed, cells.filter((c) => c === 1 || c === 3).length);

    const before = await readLitematic(file);
    const after = await readLitematic(result.output);
    assert.deepStrictEqual(after.regions[0].palette.map((p) => p.name), ['air', 'stone', 'redstone_wire']);
    assert.strictEqual(after.regions[0].bits, 2);
    const list = (s) => { const out = []; forEachBlock(s.regions[0], (x, y, z, st) => out.push(st)); return out; };
    const a = list(before);
    const b = list(after);
    assert.strictEqual(b.length, a.length);
    a.forEach((state, i) => {
        if (state.name === 'note_block') assert.strictEqual(b[i].name, 'air');
        else assert.deepStrictEqual(b[i], state);
    });
    assert.match(after.name, /不含 note_block/);
});

test('藍圖副本：BOT 讀到副本的投影會改讀原檔；原檔和副本擺在同一處算同一個投影', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-'));
    const original = path.join(dir, 'my_song_no_x.litematic'); // 原檔名本身就有 _no_ 也找得到
    fs.writeFileSync(original, '');
    const copy = path.join(dir, 'my_song_no_x_no_note_block.litematic');
    assert.strictEqual(originalSchematic(copy), original);
    assert.strictEqual(originalSchematic(path.join(dir, 'other_no_note_block.litematic')), null); // 原檔不存在
    assert.strictEqual(originalSchematic(original), null);

    const base = { dimension: 'the_end', origin: [1, 2, 3], rotation: 'NONE', mirror: 'NONE', subs: [] };
    const both = [{ ...base, schematic: original, enabled: true }, { ...base, schematic: copy, enabled: true }];
    assert.strictEqual(pickPlacement(both).placement, both[0]);
    assert.strictEqual(pickPlacement(both, 'my_song').placement, both[0]);
    const moved = [both[0], { ...both[1], origin: [9, 9, 9] }];
    assert.match(pickPlacement(moved).reason, /2 個投影開著/); // 擺在不同地方還是要問
});

test('挑投影：好幾個開著時選 BOT 現在所在維度的那個；同維度還有好幾個才要指定', () => {
    const list = [
        { schematic: 'C:\\a\\合成器(音階盒).litematic', enabled: true, dimension: 'overworld', origin: [0, 0, 0] },
        { schematic: 'C:\\a\\tokimeki.litematic', enabled: true, dimension: 'the_end', origin: [0, 0, 0] }
    ];
    assert.strictEqual(pickPlacement(list, '', 'the_end').placement, list[1]);
    assert.strictEqual(pickPlacement(list, '', 'minecraft:overworld').placement, list[0]);
    const reason = pickPlacement(list, '', 'the_nether').reason;
    assert.match(reason, /2 個投影開著/);
    assert.match(reason, /bp load 合成器\(音階盒\)/); // 告訴主人怎麼指定
});

test('告示牌的字：1.20 的 front_text（純文字或 JSON）、舊版 Text1～4；全空白當沒字', () => {
    const { signLines } = require('./litematic');
    assert.deepStrictEqual(signLines({ front_text: { messages: ['線', '{"text":"滿的","extra":[{"text":"界伏盒"}]}', '"放這裡"', ''] } }), ['線', '滿的界伏盒', '放這裡', '']);
    assert.deepStrictEqual(signLines({ Text1: '{"text":"a"}', Text2: '""', Text3: '""', Text4: '""' }), ['a', '', '', '']);
    assert.strictEqual(signLines({ front_text: { messages: ['""', '', '', ''] } }), null);
    assert.strictEqual(signLines({ Items: [] }), null);
});

test('展開藍圖：活塞頭不列入（活塞伸出會自己出現）；告示牌帶上字', () => {
    const palette = [{ name: 'air', props: {} }, { name: 'sticky_piston', props: { facing: 'south', extended: 'true' } },
        { name: 'piston_head', props: { facing: 'south' } }, { name: 'oak_wall_sign', props: { facing: 'north' } }];
    const cells = [1, 2, 3]; // x = 0 活塞、1 活塞頭、2 告示牌
    const region = { name: 'R', position: { x: 0, y: 0, z: 0 }, size: { x: 3, y: 1, z: 1 }, palette, bits: 2, longs: toBigLongs(packValues(cells, 2)),
        tiles: [{ x: 2, y: 0, z: 0, front_text: { messages: ['"甲"', '"乙"', '""', '""'] } }] };
    const placement = { origin: [10, 20, 30], rotation: 'NONE', mirror: 'NONE', subs: [] };
    const { blocks } = expandBlueprint({ regions: [region] }, placement);
    assert.deepStrictEqual([...blocks.values()].map((b) => b.name), ['sticky_piston', 'oak_wall_sign']);
    assert.deepStrictEqual(blocks.get('12,20,30').text, ['甲', '乙', '', '']);
});
test('展開藍圖：流動的水（level 不是 0）不列入，水源留著', () => {
    const palette = [{ name: 'air', props: {} }, { name: 'water', props: { level: '0' } }, { name: 'water', props: { level: '3' } }];
    const region = { name: 'R', position: { x: 0, y: 0, z: 0 }, size: { x: 3, y: 1, z: 1 }, palette, bits: 2, longs: toBigLongs(packValues([1, 2, 0], 2)), tiles: [] };
    const { blocks } = expandBlueprint({ regions: [region] }, { origin: [0, 0, 0], rotation: 'NONE', mirror: 'NONE', subs: [] });
    assert.deepStrictEqual([...blocks.keys()], ['0,0,0']);
});
