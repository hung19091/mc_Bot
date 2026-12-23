const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handleAuthError, cacheFilesFor } = require('./authHelp');

test('handleAuthError：沒有 Java 版就刪掉這個帳號的登入快取（別的帳號不動）；其他錯誤不管', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
    for (const f of ['33ba5b_live-cache.json', '33ba5b_mca-cache.json', '33ba5b_xbl-cache.json', '02b306_mca-cache.json']) fs.writeFileSync(path.join(dir, f), '{}');
    assert.strictEqual(cacheFilesFor('HIRO_QQX', dir).length, 3);
    assert.strictEqual(handleAuthError(new Error('Read error'), 'HIRO_QQX', dir), false);
    assert.strictEqual(fs.readdirSync(dir).length, 4);
    const err = new Error('Failed to obtain profile data for HIRO_QQX, does the account own minecraft?');
    assert.strictEqual(handleAuthError(err, 'HIRO_QQX', dir), true);
    assert.deepStrictEqual(fs.readdirSync(dir), ['02b306_mca-cache.json']); // HIRO_NAGA 的不動
});
