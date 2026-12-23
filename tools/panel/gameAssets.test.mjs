import test from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { findGameAssets, loadItemNames, openZip, createIconReader } from "./gameAssets.mjs";

/** 做一個最小的 zip（一個壓縮、一個沒壓縮的檔）。 */
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, compress] of files) {
    const nameBuf = Buffer.from(name);
    const data = compress ? deflateRawSync(content) : content;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(compress ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(compress ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

test("gameAssets：從 Litematica 資料夾往上找到啟動器，讀中文名稱和 jar 裡的圖示", () => {
  const root = mkdtempSync(join(tmpdir(), "panel-assets-"));
  const litematica = join(root, "instances", "1.21.11", "minecraft", "config", "litematica");
  mkdirSync(litematica, { recursive: true });
  const hash = "ab".padEnd(40, "0");
  mkdirSync(join(root, "assets", "indexes"), { recursive: true });
  mkdirSync(join(root, "assets", "objects", "ab"), { recursive: true });
  writeFileSync(join(root, "assets", "indexes", "29.json"), JSON.stringify({ objects: { "minecraft/lang/zh_tw.json": { hash } } }));
  writeFileSync(join(root, "assets", "objects", "ab", hash), JSON.stringify({
    "block.minecraft.repeater": "紅石中繼器", "item.minecraft.stick": "木棒", "block.minecraft.stone": "石頭",
    "block.minecraft.repeater.desc": "不要這個", "item.minecraft.redstone": "紅石粉", "block.minecraft.redstone_wire": "紅石線"
  }));
  const jarDir = join(root, "libraries", "com", "mojang", "minecraft", "1.21.11");
  mkdirSync(jarDir, { recursive: true });
  const png = Buffer.from("fake-png-bytes-".repeat(10));
  writeFileSync(join(jarDir, "minecraft-1.21.11-client.jar"), makeZip([
    ["assets/minecraft/textures/item/repeater.png", png, true],
    ["assets/minecraft/textures/block/stone.png", Buffer.from("stone"), false],
    ["assets/minecraft/textures/block/oak_planks.png", Buffer.from("planks"), false]
  ]));

  const found = findGameAssets({ litematicaDir: litematica });
  assert.ok(found.langFile.endsWith(hash));
  assert.ok(found.clientJar.endsWith("minecraft-1.21.11-client.jar"));
  assert.deepStrictEqual(loadItemNames(found.langFile), { repeater: "紅石中繼器", stick: "木棒", stone: "石頭", redstone: "紅石粉", redstone_wire: "紅石線" });

  const zip = openZip(found.clientJar);
  const icon = createIconReader(zip);
  assert.deepStrictEqual(icon("repeater"), png);              // 壓縮過的
  assert.strictEqual(icon("stone").toString(), "stone");       // 沒有物品圖就用方塊圖
  assert.strictEqual(icon("oak_slab").toString(), "planks");   // 半磚用木板圖
  assert.strictEqual(icon("chest"), null);
  assert.strictEqual(icon("../../etc"), null);
  zip.close();
});

test("gameAssets：找不到遊戲檔就都是 null，名稱是空的", () => {
  const found = findGameAssets({ litematicaDir: join(tmpdir(), "no-such-dir-xyz"), appData: join(tmpdir(), "no-such-appdata-xyz") });
  assert.deepStrictEqual(found, { langFile: null, clientJar: null });
  assert.deepStrictEqual(loadItemNames(null), {});
  assert.strictEqual(createIconReader(null)("stone"), null);
});
