const test = require('node:test');
const assert = require('node:assert');
const nbt = require('prismarine-nbt');

const { installMutf8Fix, decodeModifiedUtf8 } = require('./mutf8');

/** Java 的 modified UTF-8：超過 U+FFFF 的字拆成兩個 surrogate，各寫成 3 byte。 */
function javaBytes(text) {
    const bytes = [];
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 0) bytes.push(0xC0, 0x80);
        else if (c < 0x80) bytes.push(c);
        else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    return Buffer.from(bytes);
}

/** 只有一個字串欄位 a 的 NBT compound（根的名字是空字串）。 */
function nbtWithString(valueBytes) {
    return Buffer.concat([Buffer.from([0x0A, 0x00, 0x00, 0x08, 0x00, 0x01, 0x61, valueBytes.length >> 8, valueBytes.length & 0xFF]), valueBytes, Buffer.from([0x00])]);
}

const TEXT = '§3§l🎰 拉霸 ✨逸品小鎮🎄';

test('decodeModifiedUtf8：emoji 拆成兩個 3 byte 也解得回來；一般 UTF-8（4 byte）也行；壞掉的回傳 null', () => {
    assert.strictEqual(decodeModifiedUtf8(javaBytes(TEXT)), TEXT);
    assert.strictEqual(decodeModifiedUtf8(Buffer.from(TEXT, 'utf8')), TEXT);
    assert.strictEqual(decodeModifiedUtf8(Buffer.from([0x61, 0xE2, 0x41])), null);
});

test('裝了之後：NBT 裡的 emoji 不再變成「������」；本來就正常的字串、其他編碼不受影響', () => {
    const broken = javaBytes(TEXT).toString('utf8');
    assert.ok(broken.includes('\uFFFD')); // 沒裝之前：亂碼
    installMutf8Fix();
    assert.strictEqual(javaBytes(TEXT).toString('utf8'), TEXT);
    assert.strictEqual(javaBytes(TEXT).toString(), TEXT);

    const parsed = nbt.parseUncompressed(nbtWithString(javaBytes(TEXT)));
    assert.strictEqual(parsed.value.a.value, TEXT);

    assert.strictEqual(Buffer.from('普通的字 abc', 'utf8').toString('utf8'), '普通的字 abc');
    assert.strictEqual(Buffer.from('68656c6c6f', 'hex').toString('latin1'), 'hello');
    assert.strictEqual(Buffer.from([0x61, 0xE2, 0x41]).toString('utf8'), 'a\uFFFDA'); // 真的壞掉照舊
    assert.strictEqual(Buffer.from('xx' + TEXT, 'utf8').toString('utf8', 2), TEXT); // 有起點也對
});
