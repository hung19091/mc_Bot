// 修 emoji 亂碼（LOG 裡的「������」）：1.20.3 起聊天、標題、告示牌的文字都用 NBT 傳，
// NBT 字串是 Java 的「modified UTF-8」：emoji 這種超過 U+FFFF 的字拆成兩個 3 byte 的半個字（surrogate），
// 不是一般 UTF-8 的 4 byte。套件照一般 UTF-8 解，每個 emoji 就變成 6 個「�」。
// 做法：Buffer 照 UTF-8 解出來有「�」時，改用 modified UTF-8 再解一次；解得通就用新的，解不通（真的壞了）照舊。
// 原本就正常的字串完全不受影響（沒有「�」就直接回傳）。

/**
 * 用 Java 的 modified UTF-8 解 buf[start, end)：多吃 3 byte 的 surrogate、C0 80（NUL），也接受一般 4 byte UTF-8。
 * @returns {string|null} 格式不對回傳 null
 */
function decodeModifiedUtf8(buf, start = 0, end = buf.length) {
    const units = [];
    let i = start;
    const cont = (k) => i + k < end && (buf[i + k] & 0xC0) === 0x80;
    while (i < end) {
        const b0 = buf[i];
        if (b0 < 0x80) {
            units.push(b0);
            i += 1;
        } else if ((b0 & 0xE0) === 0xC0) {
            if (!cont(1)) return null;
            units.push(((b0 & 0x1F) << 6) | (buf[i + 1] & 0x3F));
            i += 2;
        } else if ((b0 & 0xF0) === 0xE0) {
            if (!cont(1) || !cont(2)) return null;
            units.push(((b0 & 0x0F) << 12) | ((buf[i + 1] & 0x3F) << 6) | (buf[i + 2] & 0x3F));
            i += 3;
        } else if ((b0 & 0xF8) === 0xF0) {
            if (!cont(1) || !cont(2) || !cont(3)) return null;
            const cp = ((b0 & 0x07) << 18) | ((buf[i + 1] & 0x3F) << 12) | ((buf[i + 2] & 0x3F) << 6) | (buf[i + 3] & 0x3F);
            if (cp > 0x10FFFF || cp < 0x10000) return null;
            const v = cp - 0x10000;
            units.push(0xD800 + (v >> 10), 0xDC00 + (v & 0x3FF));
            i += 4;
        } else {
            return null;
        }
    }
    let text = '';
    for (let k = 0; k < units.length; k += 4096) text += String.fromCharCode(...units.slice(k, k + 4096));
    return text;
}

let installed = false;

/** 換掉 Buffer.prototype.toString：UTF-8 解出「�」時改用 modified UTF-8 再解。只裝一次。 */
function installMutf8Fix() {
    if (installed) return;
    installed = true;
    const original = Buffer.prototype.toString;
    Buffer.prototype.toString = function toString(encoding, start, end) {
        const text = original.call(this, encoding, start, end);
        if (text.indexOf('\uFFFD') === -1) return text;
        const enc = encoding === undefined ? 'utf8' : String(encoding).toLowerCase();
        if (enc !== 'utf8' && enc !== 'utf-8') return text;
        const s = start === undefined ? 0 : Math.max(0, Math.trunc(start) || 0);
        const e = end === undefined ? this.length : Math.min(this.length, Math.trunc(end) || 0);
        if (e <= s) return text;
        const fixed = decodeModifiedUtf8(this, s, e);
        return fixed !== null ? fixed : text; // 原本就是「�」的字（EF BF BD）解出來一樣是「�」，不會變差
    };
}

module.exports = { installMutf8Fix, decodeModifiedUtf8 };
