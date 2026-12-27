// 伺服器比 BOT 新（BOT 用 1.20.4 連線）時，舊版沒有的新物品會被伺服器換成長得像的舊物品，
// 再加上「1.21.4 Open Eyeblossom」這種自訂名稱。BOT 看到的 item.name 是替身（例如 torchflower），
// 只能靠這個名稱認出它其實是別的東西。

const VIA_NAME = /^(1\.\d+(?:\.\d+)?)\s+(\S.*)$/;

/** 文字元件（JSON 字串、物件、陣列）攤平成純文字。 */
function flattenText(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^[[{"]/.test(trimmed)) {
            try {
                return flattenText(JSON.parse(trimmed));
            } catch {
                return value;
            }
        }
        return value;
    }
    if (Array.isArray(value)) return value.map(flattenText).join('');
    if (typeof value === 'object') {
        if ('value' in value && 'type' in value) return flattenText(value.value); // NBT 標籤
        return flattenText(value.text) + flattenText(value.extra);
    }
    return String(value);
}

/**
 * 伺服器換過的新版物品：回傳 { version, name }（例如 { version: '1.21.4', name: 'Open Eyeblossom' }），不是回傳 null。
 * @param {{customName?: any}} item
 */
function viaOriginal(item) {
    if (!item || !item.customName) return null;
    const match = flattenText(item.customName).replace(/§[0-9a-fk-or]/gi, '').trim().match(VIA_NAME);
    return match ? { version: match[1], name: match[2] } : null;
}

const isViaItem = (item) => Boolean(viaOriginal(item));

/** 顯示用：「Open Eyeblossom（1.21.4 新物品，BOT 看成 torchflower）」 */
function viaLabel(item) {
    const original = viaOriginal(item);
    return original ? `${original.name}（${original.version} 新物品，BOT 看成 ${item.name}）` : item.name;
}

module.exports = { viaOriginal, isViaItem, viaLabel, flattenText };
