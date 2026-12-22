// 建築模式認得的方塊：中文名稱 ↔ 方塊 ID，以及放的時候要注意什麼。
// 目前只支援「放下去就好」的方塊（沒有方向，或只有原木那種軸向）和音階盒。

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
    blue_wool: ['藍色羊毛']
};

// 紅石類：要放在撐得住的方塊上面；中繼器要轉方向、調延遲。物品名稱和方塊不一樣的寫在 item
const REDSTONE_BLOCKS = {
    redstone_wire: { names: ['紅石粉', '紅石', '紅石線', 'redstone'], item: 'redstone' },
    repeater: { names: ['中繼器', '紅石中繼器'], item: 'repeater' }
};

const NOTE_BLOCK = 'note_block';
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
    if (SIMPLE_BLOCKS[text] || REDSTONE_BLOCKS[text]) return text;
    for (const [id, { names }] of Object.entries(REDSTONE_BLOCKS)) {
        if (names.includes(text)) return id;
    }
    for (const [id, aliases] of Object.entries(SIMPLE_BLOCKS)) {
        if (aliases.includes(text)) return id;
    }
    return null;
}

function displayName(id) {
    if (id === NOTE_BLOCK) return '音階盒';
    if (REDSTONE_BLOCKS[id]) return REDSTONE_BLOCKS[id].names[0];
    return SIMPLE_BLOCKS[id] ? SIMPLE_BLOCKS[id][0] : id;
}

function isGravityBlock(id) {
    return GRAVITY_BLOCKS.has(id) || id.endsWith('_concrete_powder');
}

/** BOT 會不會放這種方塊（全部蓋時，不會的列給主人自己蓋）。 */
function isBuildable(id) {
    return id === NOTE_BLOCK || Object.prototype.hasOwnProperty.call(SIMPLE_BLOCKS, id) || Object.prototype.hasOwnProperty.call(REDSTONE_BLOCKS, id);
}

function isRedstoneBlock(id) {
    return Object.prototype.hasOwnProperty.call(REDSTONE_BLOCKS, id);
}

/** 方塊要用身上哪種物品放（紅石粉 → redstone），其他跟方塊同名。 */
function itemForBlock(id) {
    return (REDSTONE_BLOCKS[id] && REDSTONE_BLOCKS[id].item) || id;
}

/** 主人打「全部」：全部蓋藍圖裡 BOT 會放的所有方塊。 */
const ALL_WORDS = ['全部', '全', 'all'];

function isAllWord(word) {
    return ALL_WORDS.includes(String(word).trim().toLowerCase());
}

function supportedText() {
    return ['音階盒', ...Object.values(SIMPLE_BLOCKS).map((aliases) => aliases[0]), ...Object.values(REDSTONE_BLOCKS).map((b) => b.names[0])].join('、');
}

module.exports = { resolveBlockName, displayName, isGravityBlock, isBuildable, isRedstoneBlock, itemForBlock, isAllWord, supportedText, NOTE_BLOCK, SIMPLE_BLOCKS, REDSTONE_BLOCKS };
