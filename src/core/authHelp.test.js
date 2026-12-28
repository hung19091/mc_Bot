const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handleAuthError, diagnoseNoProfile, cacheFilesFor } = require('./authHelp');

const NO_PROFILE = new Error('Failed to obtain profile data for HIRO_QQX, does the account own minecraft?');

function cacheDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
    for (const f of ['33ba5b_live-cache.json', '33ba5b_xbl-cache.json', '02b306_mca-cache.json']) fs.writeFileSync(path.join(dir, f), '{}');
    fs.writeFileSync(path.join(dir, '33ba5b_mca-cache.json'), JSON.stringify({ mca: { access_token: 'tok' } }));
    return dir;
}
const answer = (status) => async (url, options) => {
    assert.match(url, /minecraft\/profile/);
    assert.strictEqual(options.headers.Authorization, 'Bearer tok');
    return { status };
};

test('拿不到角色資料：問一次角色資料回 404（沒有 Java 版）才刪掉這個帳號的登入快取，別的帳號不動', async () => {
    const dir = cacheDir();
    try {
        assert.strictEqual(cacheFilesFor('HIRO_QQX', dir).length, 3);
        const result = await diagnoseNoProfile('HIRO_QQX', dir, answer(404));
        assert.deepStrictEqual(result, { kind: 'no-java', status: 404, deleted: 3 });
        assert.deepStrictEqual(fs.readdirSync(dir), ['02b306_mca-cache.json']); // HIRO_NAGA 的不動
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('拿不到角色資料：限流（429）、伺服器錯誤、連不上都只是暫時的，登入資料保留', async () => {
    const dir = cacheDir();
    try {
        assert.strictEqual((await diagnoseNoProfile('HIRO_QQX', dir, answer(429))).kind, 'rate-limited');
        assert.strictEqual((await diagnoseNoProfile('HIRO_QQX', dir, answer(503))).kind, 'temporary');
        assert.strictEqual((await diagnoseNoProfile('HIRO_QQX', dir, async () => { throw new Error('ECONNRESET'); })).kind, 'temporary');
        assert.strictEqual(fs.readdirSync(dir).length, 4);
        assert.strictEqual((await diagnoseNoProfile('HIRO_QQX', dir, answer(401))).kind, 'bad-token'); // 權杖壞了就重新登入
        assert.deepStrictEqual(fs.readdirSync(dir), ['02b306_mca-cache.json']);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('handleAuthError：只接「拿不到角色資料」，其他錯誤不管', async () => {
    const dir = cacheDir();
    try {
        assert.strictEqual(handleAuthError(new Error('Read error'), 'HIRO_QQX', dir, answer(429)), false);
        assert.strictEqual(handleAuthError(NO_PROFILE, 'HIRO_QQX', dir, answer(429)), true);
        assert.strictEqual((await handleAuthError.pending).kind, 'rate-limited');
        assert.strictEqual(fs.readdirSync(dir).length, 4);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
