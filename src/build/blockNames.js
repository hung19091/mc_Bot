// 建築模式認得的方塊：中文名稱 ↔ 方塊 ID，以及放的時候要注意什麼。
//   音階盒、紅石粉、中繼器：各自有專門的放法
//   簡單方塊：沒有方向（或只有原木那種軸向）的完整方塊。下面 SIMPLE_BLOCKS 是有中文名稱的，
//             其他同類的（各色羊毛、混凝土、原木…）也會放，名稱用英文 ID
//   靠著別的方塊的（ATTACHED_BLOCKS）：火把、鐵軌、梯子、拉桿、按鈕、箱子…，見 attachedBlock.js
//   形狀會變的（shapedKind）：樓梯、半磚、柵欄、玻璃片、牆、門、地板門、柵欄門、燈籠、木桶、樹葉、草地…，見 shapedBlock.js
//   照面向放的（mount: 'look6'、'crafter'、'hopper'）：活塞、黏性活塞、發射器、投擲器、偵測器、合成器、漏斗，見 attachedBlock.js
//   告示牌（牆上的、立著的 16 個方向）：照藍圖寫字
// 還不會放的：吊牌、盆栽（要兩種材料）、床之類，列給主人自己蓋。
// 屏障、光源：廢土拿得到（材料站有），照簡單方塊放（隔空放）；光源的亮度看物品，放完比對 level。
// 生存拿不到的（結構空位、指令方塊…）：BOT 不放，回報時另外標「生存拿不到」。
// 通用規則（genericInfo）：上面都沒認到的方塊，照它的狀態值套現有的放法（旗幟、頭顱、壓力板、珊瑚、鐵砧、界伏盒…），
//   預設開著；GENERIC_CONFIG.enabled = false 就全部回到「要你蓋」，exclude 可以只擋某幾種。
// 活塞頭：活塞通電伸出就會自己出現，不用蓋（讀藍圖時就拿掉，見 blueprint.js）。

// 簡單方塊：中文名稱（第一個是回報用的）
const SIMPLE_BLOCKS = {
    stone: ['石頭', '石'],
    cobblestone: ['鵝卵石', '圓石'],
    glass: ['玻璃'],
    oak_planks: ['橡木材', '木板', '橡木板'],
    clay: ['黏土'],
    hay_block: ['乾草', '乾草捆', '稻草'],
    sand: ['沙子', '沙'],
    dirt: ['泥土', '土'],
    blue_wool: ['藍色羊毛'],
    // 廢土有開放拿：屏障是看不見的完整方塊；光源沒有碰撞箱，一樣隔空放
    barrier: ['屏障', '屏障方塊'],
    light: ['光源', '光源方塊']
};

// 紅石類：要放在撐得住的方塊上面；中繼器要轉方向、調延遲。物品名稱和方塊不一樣的寫在 item
const REDSTONE_BLOCKS = {
    redstone_wire: { names: ['紅石粉', '紅石', '紅石線', 'redstone'], item: 'redstone' },
    repeater: { names: ['中繼器', '紅石中繼器'], item: 'repeater' },
    comparator: { names: ['比較器', '紅石比較器'], item: 'comparator' }
};

// 靠著別的方塊放的：mount 決定靠哪個方塊、點哪一面（attachedBlock.js）
//   floor：放在底下方塊的頂面（底下要實心）
//   wall：貼在牆上，facing 是朝外的方向，撐它的方塊在反方向
//   face：拉桿、按鈕，看 face 是 floor／wall／ceiling
//   look：箱子、熔爐、雕刻南瓜，方向看 BOT 面向哪邊（朝向 BOT），隔空放就好
const ATTACHED_BLOCKS = {
    redstone_torch: { names: ['紅石火把'], item: 'redstone_torch', mount: 'floor' },
    redstone_wall_torch: { names: ['牆上的紅石火把'], item: 'redstone_torch', mount: 'wall' },
    torch: { names: ['火把'], item: 'torch', mount: 'floor' },
    wall_torch: { names: ['牆上的火把'], item: 'torch', mount: 'wall' },
    soul_torch: { names: ['靈魂火把'], item: 'soul_torch', mount: 'floor' },
    soul_wall_torch: { names: ['牆上的靈魂火把'], item: 'soul_torch', mount: 'wall' },
    rail: { names: ['鐵軌', '軌道'], item: 'rail', mount: 'floor' },
    powered_rail: { names: ['動力鐵軌', '充能鐵軌'], item: 'powered_rail', mount: 'floor' },
    detector_rail: { names: ['偵測鐵軌'], item: 'detector_rail', mount: 'floor' },
    activator_rail: { names: ['觸發鐵軌'], item: 'activator_rail', mount: 'floor' },
    ladder: { names: ['梯子'], item: 'ladder', mount: 'wall' },
    lever: { names: ['拉桿'], item: 'lever', mount: 'face' },
    stone_button: { names: ['石頭按鈕', '石按鈕'], item: 'stone_button', mount: 'face' },
    chest: { names: ['箱子'], item: 'chest', mount: 'look' },
    trapped_chest: { names: ['陷阱箱'], item: 'trapped_chest', mount: 'look' },
    furnace: { names: ['熔爐'], item: 'furnace', mount: 'look' },
    blast_furnace: { names: ['高爐'], item: 'blast_furnace', mount: 'look' },
    smoker: { names: ['煙燻爐'], item: 'smoker', mount: 'look' },
    carved_pumpkin: { names: ['雕刻南瓜'], item: 'carved_pumpkin', mount: 'look' },
    jack_o_lantern: { names: ['南瓜燈'], item: 'jack_o_lantern', mount: 'look' },
    // look6：六個方向都可以，正面朝向 BOT（BOT 面向的反方向；往上看、往下看就是朝下、朝上）
    piston: { names: ['活塞'], item: 'piston', mount: 'look6' },
    sticky_piston: { names: ['黏性活塞', '黏活塞'], item: 'sticky_piston', mount: 'look6' },
    dispenser: { names: ['發射器'], item: 'dispenser', mount: 'look6' },
    dropper: { names: ['投擲器'], item: 'dropper', mount: 'look6' },
    // 偵測器：看的那面（facing）跟 BOT 面向同一邊，屁股（輸出）朝 BOT
    observer: { names: ['偵測器', '觀察者'], item: 'observer', mount: 'look6', same: true },
    crafter: { names: ['合成器', '自動合成器'], item: 'crafter', mount: 'crafter' },
    // 漏斗：方向看點的是哪一面（朝向被點的那格），不看 BOT 面向
    hopper: { names: ['漏斗'], item: 'hopper', mount: 'hopper' }
};

const NOTE_BLOCK = 'note_block';
// 水源：拿水桶倒（waterBlock.js）；「全部蓋」不蓋，要主人單獨指定
const WATER = 'water';
const WATER_ALIASES = ['水', '水源', '水桶'];
const NOTE_ALIASES = ['音階盒', '音符盒', 'note', 'noteblock'];

// 底下是空氣會掉下去的方塊
const GRAVITY_BLOCKS = new Set(['sand', 'red_sand', 'gravel']);

/**
 * 私訊打的名稱 → 方塊 ID；認不得回傳 null。英文 ID 也可以（例如 sand、minecraft:sand）。
 * @param {string} word
 */
function resolveBlockName(word) {
    const text = String(word).trim().toLowerCase().replace(/^minecraft:/, '');
    if (text === NOTE_BLOCK || NOTE_ALIASES.includes(text)) return NOTE_BLOCK;
    if (text === WATER || WATER_ALIASES.includes(text)) return WATER;
    if (SIMPLE_BLOCKS[text] || REDSTONE_BLOCKS[text]) return text;
    for (const [id, { names }] of Object.entries(REDSTONE_BLOCKS)) {
        if (names.includes(text)) return id;
    }
    for (const [id, aliases] of Object.entries(SIMPLE_BLOCKS)) {
        if (aliases.includes(text)) return id;
    }
    for (const [id, { names }] of Object.entries(ATTACHED_BLOCKS)) {
        if (names.includes(text)) return id;
    }
    if (attachedInfo(text) || shapedKind(text) || isPlainFullBlock(text)) return text; // 英文 ID：red_wool、oak_button…
    return null;
}

function displayName(id) {
    if (id === NOTE_BLOCK) return '音階盒';
    if (id === WATER) return '水源';
    if (REDSTONE_BLOCKS[id]) return REDSTONE_BLOCKS[id].names[0];
    if (ATTACHED_BLOCKS[id]) return ATTACHED_BLOCKS[id].names[0];
    if (SIMPLE_BLOCKS[id]) return SIMPLE_BLOCKS[id][0];
    // 自己的名稱表沒有（例如牆上的告示牌）：用遊戲的繁中名稱，沒有才是英文 ID
    return require('../core/itemNames').zhName(id);
}

let registry = null;
/** 方塊資料（形狀、狀態）：照 config 的遊戲版本，第一次用到才讀。 */
function blockRegistry() {
    if (!registry) registry = require('prismarine-registry')(require('../../config').BOT_OPTIONS.version);
    return registry;
}

const own = (table, id) => Object.prototype.hasOwnProperty.call(table, id);

/**
 * 靠著別的方塊放的方塊資料（{ names, item, mount }）；不是回傳 null。
 * 各種木頭按鈕跟石頭按鈕一樣放，名稱用英文 ID。
 */
function attachedInfo(id) {
    if (own(ATTACHED_BLOCKS, id)) return ATTACHED_BLOCKS[id];
    if (typeof id === 'string' && id.endsWith('_button') && blockRegistry().blocksByName[id]) return { names: [id], item: id, mount: 'face' };
    // 各種木頭的牆上告示牌：物品是立著的那種（oak_wall_sign → oak_sign），放好照藍圖寫字
    if (typeof id === 'string' && id.endsWith('_wall_sign') && !id.endsWith('_hanging_wall_sign') && blockRegistry().blocksByName[id]) {
        const item = id.replace(/_wall_sign$/, '_sign');
        if (blockRegistry().itemsByName[item]) return { names: [id], item, mount: 'wall', sign: true };
    }
    // 立著的告示牌（oak_sign…）：放在底下方塊上面，方向（rotation 0～15）看 BOT 面向
    if (typeof id === 'string' && id.endsWith('_sign') && !id.endsWith('_hanging_sign') && !id.endsWith('_wall_sign')
        && blockRegistry().blocksByName[id] && blockRegistry().itemsByName[id]) {
        return { names: [id], item: id, mount: 'standing', sign: true };
    }
    // 通用規則（simple 的走簡單方塊，不算靠著放的）
    const generic = genericInfo(id);
    if (generic && generic.mount !== 'simple') return generic;
    return null;
}

// 形狀會變的方塊：名稱結尾 → 種類（先比對的優先：_fence_gate 要在 _fence 前面）
const SHAPED_SUFFIXES = [
    ['_stairs', 'stairs'], ['_slab', 'slab'], ['_trapdoor', 'trapdoor'], ['_door', 'door'], ['_fence_gate', 'gate'],
    ['_fence', 'plain'], ['_pane', 'plain'], ['_wall', 'plain'], ['_leaves', 'plain']
];
const SHAPED_BLOCKS = { iron_bars: 'plain', grass_block: 'plain', lantern: 'lantern', soul_lantern: 'lantern', chain: 'chain', barrel: 'barrel' };

/**
 * 形狀會變的方塊是哪一種（shapedBlock.js 照種類決定怎麼放）；不是回傳 null。
 * plain：狀態全部是遊戲自己算的（柵欄連接、樹葉距離…），放下去就好。
 */
function shapedKind(id) {
    if (typeof id !== 'string') return null;
    const suffix = SHAPED_SUFFIXES.find(([end]) => id.endsWith(end));
    const kind = own(SHAPED_BLOCKS, id) ? SHAPED_BLOCKS[id] : suffix && suffix[1];
    if (!kind) return null;
    const reg = blockRegistry();
    return reg.blocksByName[id] && reg.itemsByName[id] ? kind : null;
}

/**
 * 名稱不同但算蓋好了：要草地、現場是泥土（草會自己長過去，被蓋住的草也會變回泥土）；
 * 要水源、現場是氣泡柱（水源在靈魂沙／岩漿塊的氣泡柱正上方會自己變成氣泡柱，一樣是水源）。
 */
function countsAsBuilt(want, now) {
    return want === now || (want === 'grass_block' && now === 'dirt') || (want === 'water' && now === 'bubble_column');
}

/** 沒有方向（或只有軸向）的完整方塊，而且有同名的物品：照簡單方塊放（各色羊毛、混凝土、原木…）。 */
function isPlainFullBlock(id) {
    if (own(SIMPLE_BLOCKS, id)) return true;
    const reg = blockRegistry();
    const block = reg.blocksByName[id];
    if (!block || block.boundingBox !== 'block' || !reg.itemsByName[id]) return false;
    return (block.states || []).every((state) => state.name === 'axis');
}

function isGravityBlock(id) {
    return GRAVITY_BLOCKS.has(id) || id.endsWith('_concrete_powder');
}

// 生存模式拿不到的方塊（只有創造模式或指令給得到）
const CREATIVE_ONLY = new Set(['structure_void', 'command_block', 'chain_command_block', 'repeating_command_block',
    'structure_block', 'jigsaw', 'bedrock', 'end_portal_frame', 'reinforced_deepslate', 'spawner', 'trial_spawner', 'vault', 'test_block', 'test_instance_block']);

/** 生存拿不到的方塊（回報時標「生存拿不到」，不叫主人補貨）。屏障、光源廢土拿得到，不算。 */
function isCreativeOnly(id) {
    return CREATIVE_ONLY.has(id);
}

// ---------- 通用規則 ----------
const GENERIC_CONFIG = {
    enabled: true,         // false：通用規則全部關掉，這些方塊回到「要你蓋」
    exclude: new Set(),    // 只擋某幾種（方塊 ID），例如發現某種一直放錯
    // 遊戲自己算的狀態（放下去不用管、也不比對）
    ignoredStates: new Set(['waterlogged', 'powered', 'lit', 'snowy', 'power', 'signal_fire']),
    // 朝向跟一般規則（正面朝向玩家）不一樣的（照原版放置規則，還沒實測）：
    //   cw：facing = 玩家面向順時針轉 90°（鐵砧）；same：facing = 玩家面向（營火）
    lookRotate: { anvil: 'cw', chipped_anvil: 'cw', damaged_anvil: 'cw', campfire: 'same', soul_campfire: 'same' },
    // 頭顱的 rotation 跟告示牌、旗幟差 180°（原版告示牌、旗幟是玩家面向 +180°，頭顱沒加）
    rotationOffset: { skeleton_skull: 8, wither_skeleton_skull: 8, zombie_head: 8, player_head: 8, creeper_head: 8, dragon_head: 8, piglin_head: 8 },
    // 配得到規則但放法其實不對的：要在水裡（海草、蛙卵）、要吊在天花板下（垂根、孢子花）；界伏盒另外擋（見 classifyGeneric）
    never: new Set(['air', 'cave_air', 'void_air', 'seagrass', 'frogspawn', 'hanging_roots', 'spore_blossom'])
};
const HORIZONTAL = ['north', 'south', 'east', 'west'];
const genericCache = new Map();

/** 牆上版本（white_wall_banner、skeleton_wall_skull、player_wall_head）用哪個物品；不是回傳 null。 */
function wallItemName(id) {
    if (!id.includes('_wall_')) return null;
    const item = id.replace('_wall_', '_');
    return blockRegistry().itemsByName[item] ? item : null;
}

/**
 * 通用規則：前面的表都沒認到的方塊，照狀態值配現有的放法；配不到回傳 null。
 *   simple：完整方塊、狀態都是遊戲自己算的（紅石燈、銅燈、標靶…）→ 照簡單方塊放
 *   floor：不是完整方塊、狀態都是遊戲算的（壓力板、珊瑚、花、蜘蛛網…）→ 點底下方塊的頂面
 *   standing：只有 rotation（旗幟、頭顱）→ 跟立著的告示牌一樣轉角度
 *   wall：名字有 wall_、只有水平 facing（牆上的旗幟、頭顱）→ 跟牆上的火把一樣
 *   wall6：facing 六個方向（界伏盒、終界燭、避雷針、紫水晶）→ 點撐它的方塊朝 facing 那一面
 *   look：只有水平 facing（鐵砧、織布機、切石機、釉陶…）→ 正面朝向玩家（lookRotate 的例外另外轉）
 *   face：face + facing（砂輪）→ 跟拉桿一樣
 * @returns {{names: string[], item: string, mount: string, generic: true, rotate?: string}|null}
 */
function genericInfo(id) {
    if (!GENERIC_CONFIG.enabled || typeof id !== 'string' || GENERIC_CONFIG.exclude.has(id)) return null;
    if (genericCache.has(id)) return genericCache.get(id);
    const info = classifyGeneric(id);
    genericCache.set(id, info);
    return info;
}

function classifyGeneric(id) {
    const reg = blockRegistry();
    const block = reg.blocksByName[id];
    if (!block || CREATIVE_ONLY.has(id) || id === NOTE_BLOCK || id === WATER || own(REDSTONE_BLOCKS, id) || own(ATTACHED_BLOCKS, id)) return null;
    if (GENERIC_CONFIG.never.has(id) || id.endsWith('shulker_box')) return null; // 界伏盒：BOT 身上裝材料的盒子可能被拿去放掉
    if (/_sign$/.test(id) || id.endsWith('_button') || shapedKind(id) || isPlainFullBlock(id)) return null; // 告示牌（吊牌）、按鈕、已經有放法的不接
    const item = reg.itemsByName[id] ? id : wallItemName(id);
    if (!item) return null;
    const states = (block.states || []).filter((s) => !GENERIC_CONFIG.ignoredStates.has(s.name));
    const keys = states.map((s) => s.name).sort().join(',');
    const facing = states.find((s) => s.name === 'facing');
    const facingValues = facing && Array.isArray(facing.values) ? facing.values : [];
    const base = { names: [id], item, generic: true };
    if (keys === '') return { ...base, mount: block.boundingBox === 'block' ? 'simple' : 'floor' };
    if (keys === 'rotation') return { ...base, mount: 'standing', ...(GENERIC_CONFIG.rotationOffset[id] ? { rotationOffset: GENERIC_CONFIG.rotationOffset[id] } : {}) };
    if (keys === 'face,facing') return { ...base, mount: 'face' };
    if (keys === 'facing' && facingValues.length === 6) return { ...base, mount: 'wall6' };
    if (keys === 'facing' && facingValues.length === 4 && facingValues.every((v) => HORIZONTAL.includes(v))) {
        if (id.includes('_wall_')) return { ...base, mount: 'wall' };
        return { ...base, mount: 'look', ...(GENERIC_CONFIG.lookRotate[id] ? { rotate: GENERIC_CONFIG.lookRotate[id] } : {}) };
    }
    return null;
}

/** 材料站的樣品可能是哪幾種方塊：物品本身，有牆上版本的（旗幟、頭顱、告示牌）牆上的也算。 */
function markerBlocksFor(item) {
    const reg = blockRegistry();
    const wall = [item.replace(/_banner$/, '_wall_banner'), item.replace(/_skull$/, '_wall_skull'), item.replace(/_head$/, '_wall_head'), item.replace(/_sign$/, '_wall_sign')]
        .filter((n) => n !== item && reg.blocksByName[n] && !/_hanging_/.test(n));
    return [item, ...wall];
}

/** BOT 會不會放這種方塊（全部蓋時，不會的列給主人自己蓋）。 */
function isBuildable(id) {
    return id === NOTE_BLOCK || id === WATER || own(REDSTONE_BLOCKS, id) || Boolean(attachedInfo(id)) || Boolean(shapedKind(id)) || isPlainFullBlock(id) || Boolean(genericInfo(id));
}

/** 這種方塊是不是通用規則接手的（放錯、放不上要多記 LOG）。 */
function isGenericBlock(id) {
    return Boolean(genericInfo(id));
}

function isAttachedBlock(id) {
    return Boolean(attachedInfo(id));
}

function isRedstoneBlock(id) {
    return Object.prototype.hasOwnProperty.call(REDSTONE_BLOCKS, id);
}

/** 方塊要用身上哪種物品放（紅石粉 → redstone），其他跟方塊同名。 */
function itemForBlock(id) {
    if (id === WATER) return 'water_bucket';
    if (REDSTONE_BLOCKS[id]) return REDSTONE_BLOCKS[id].item;
    const attached = attachedInfo(id);
    return attached ? attached.item : id;
}

/** 主人打「全部」：全部蓋藍圖裡 BOT 會放的所有方塊。 */
const ALL_WORDS = ['全部', '全', 'all'];

function isAllWord(word) {
    return ALL_WORDS.includes(String(word).trim().toLowerCase());
}

function supportedText() {
    return ['音階盒', ...Object.values(SIMPLE_BLOCKS).map((aliases) => aliases[0]), ...Object.values(REDSTONE_BLOCKS).map((b) => b.names[0]),
        ...Object.values(ATTACHED_BLOCKS).filter((b) => !b.names[0].startsWith('牆上')).map((b) => b.names[0]),
        '其他沒有方向的完整方塊（用英文 ID，例如 red_wool）'].join('、');
}

module.exports = {
    resolveBlockName, displayName, isGravityBlock, isCreativeOnly, genericInfo, isGenericBlock, markerBlocksFor, GENERIC_CONFIG, isBuildable, isRedstoneBlock, isAttachedBlock, attachedInfo, isPlainFullBlock, shapedKind, countsAsBuilt,
    itemForBlock, isAllWord, supportedText, NOTE_BLOCK, WATER, SIMPLE_BLOCKS, REDSTONE_BLOCKS, ATTACHED_BLOCKS
};
