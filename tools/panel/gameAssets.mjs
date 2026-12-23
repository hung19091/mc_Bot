// 控制台背包畫面用的物品中文名稱和圖示：直接讀自己電腦上遊戲的檔案（不另外下載、不放進專案）。
//   中文名稱：啟動器 assets 裡的 zh_tw.json（物品 id → 「紅石中繼器」）
//   圖示：minecraft-版本-client.jar 裡的 textures/item、textures/block 圖片
// 找不到遊戲檔就只顯示英文 id 和文字方塊，不影響其他功能。
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

const versionKey = (v) => v.split(/[.-]/).map((n) => String(Number(n) || 0).padStart(4, "0")).join(".");

/** 從某個資料夾往上找，第一個含有 sub 的上層資料夾。 */
function findUp(start, sub) {
  let dir = start;
  for (let i = 0; dir && i < 12; i += 1) {
    if (existsSync(join(dir, sub))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** assets/indexes 裡最新的那份有 zh_tw 的語言檔。 */
function findLangFile(assetsDir) {
  const indexes = join(assetsDir, "indexes");
  if (!existsSync(indexes)) return null;
  const files = readdirSync(indexes).filter((f) => f.endsWith(".json"))
    .map((f) => join(indexes, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const file of files) {
    try {
      const entry = JSON.parse(readFileSync(file, "utf8")).objects?.["minecraft/lang/zh_tw.json"];
      if (!entry) continue;
      const path = join(assetsDir, "objects", entry.hash.slice(0, 2), entry.hash);
      if (existsSync(path)) return path;
    } catch {
      // 壞掉的索引跳過
    }
  }
  return null;
}

/** 最新版本的 client.jar（Prism：libraries/com/mojang/minecraft/版本/；官方啟動器：versions/版本/版本.jar）。 */
function findClientJar(root) {
  const prism = join(root, "libraries", "com", "mojang", "minecraft");
  if (existsSync(prism)) {
    for (const v of readdirSync(prism).sort((a, b) => versionKey(b).localeCompare(versionKey(a)))) {
      const jar = join(prism, v, `minecraft-${v}-client.jar`);
      if (existsSync(jar)) return jar;
    }
  }
  const versions = join(root, "versions");
  if (existsSync(versions)) {
    for (const v of readdirSync(versions).filter((d) => /^\d+\.\d+/.test(d)).sort((a, b) => versionKey(b).localeCompare(versionKey(a)))) {
      const jar = join(versions, v, `${v}.jar`);
      if (existsSync(jar)) return jar;
    }
  }
  return null;
}

/**
 * 找遊戲檔：先找 Litematica 設定資料夾所在的啟動器（config.js 的 BUILD.LITEMATICA_CONFIG_DIR），再找官方啟動器的 .minecraft。
 * @param {{litematicaDir?: string, appData?: string}} where
 * @returns {{langFile: string|null, clientJar: string|null}}
 */
export function findGameAssets({ litematicaDir, appData } = {}) {
  const roots = [];
  if (litematicaDir) {
    const prismRoot = findUp(litematicaDir, join("libraries", "com", "mojang", "minecraft"));
    if (prismRoot) roots.push(prismRoot);
  }
  if (appData) roots.push(join(appData, ".minecraft"));
  let langFile = null;
  let clientJar = null;
  for (const root of roots) {
    langFile ||= findLangFile(join(root, "assets"));
    clientJar ||= findClientJar(root);
  }
  return { langFile, clientJar };
}

/** 語言檔 → { 物品id: 中文名 }（block.minecraft.x 和 item.minecraft.x，物品優先）。 */
export function loadItemNames(langFile) {
  if (!langFile) return {};
  const lang = JSON.parse(readFileSync(langFile, "utf8"));
  const names = {};
  for (const [key, value] of Object.entries(lang)) {
    const m = /^(block|item)\.minecraft\.([a-z0-9_]+)$/.exec(key);
    if (m && (m[1] === "item" || !names[m[2]])) names[m[2]] = value;
  }
  return names;
}

/** 只讀需要的那幾個檔案的 zip（jar）讀取器。 */
export function openZip(file) {
  const fd = openSync(file, "r");
  const size = statSync(file).size;
  const read = (pos, len) => {
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, pos);
    return buf;
  };
  // 檔尾的 End of Central Directory（最後 64KB 內）
  const tailLen = Math.min(size, 65557);
  const tail = read(size - tailLen, tailLen);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("不是 zip 檔");
  const count = tail.readUInt16LE(eocd + 10);
  const dirSize = tail.readUInt32LE(eocd + 12);
  const dirOffset = tail.readUInt32LE(eocd + 16);
  const dir = read(dirOffset, dirSize);
  const entries = new Map();
  for (let p = 0, i = 0; i < count && p < dir.length; i += 1) {
    const method = dir.readUInt16LE(p + 10);
    const compSize = dir.readUInt32LE(p + 20);
    const nameLen = dir.readUInt16LE(p + 28);
    const extraLen = dir.readUInt16LE(p + 30);
    const commentLen = dir.readUInt16LE(p + 32);
    const offset = dir.readUInt32LE(p + 42);
    const name = dir.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    has: (name) => entries.has(name),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const local = read(e.offset, 30);
      const start = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const data = read(start, e.compSize);
      return e.method === 0 ? data : inflateRawSync(data);
    },
    close: () => closeSync(fd)
  };
}

const ICON_ALIASES = { // 物品圖和方塊圖檔名對不上的
  grass_block: "block/grass_block_side",
  crafting_table: "block/crafting_table_front",
  furnace: "block/furnace_front",
  smoker: "block/smoker_front",
  blast_furnace: "block/blast_furnace_front",
  tnt: "block/tnt_side",
  piston: "block/piston_side",
  sticky_piston: "block/piston_side",
  observer: "block/observer_front",
  dispenser: "block/dispenser_front",
  dropper: "block/dropper_front",
  barrel: "block/barrel_side"
};

/** 物品 id → 圖示 PNG（Buffer）；找不到回傳 null。結果會記住。 */
export function createIconReader(zip) {
  const cache = new Map();
  return (name) => {
    if (!zip || !/^[a-z0-9_]+$/.test(name)) return null;
    if (cache.has(name)) return cache.get(name);
    const base = "assets/minecraft/textures/";
    const candidates = [ICON_ALIASES[name], `item/${name}`, `block/${name}`, `block/${name}_front`, `block/${name}_side`, `block/${name}_top`,
      `block/${name.replace(/_(slab|stairs|wall|fence|fence_gate|pressure_plate|button)$/, "")}`,
      `block/${name.replace(/_(slab|stairs|wall|fence|fence_gate|pressure_plate|button)$/, "")}s`,
      `block/${name.replace(/_(slab|stairs|wall|fence|fence_gate|pressure_plate|button)$/, "")}_planks`,
      `block/${name.replace(/_(wood|hyphae)$/, (m) => (m === "_wood" ? "_log" : "_stem"))}`]
      .filter(Boolean).map((c) => `${base}${c}.png`);
    let png = null;
    for (const file of candidates) {
      if (zip.has(file)) {
        png = zip.read(file);
        break;
      }
    }
    cache.set(name, png);
    return png;
  };
}
