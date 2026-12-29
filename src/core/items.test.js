const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { trackBorrowed, restoreBorrowed, getBorrowed, isProtectedItem } = require('./items');

test('借用紀錄：存成檔案，重開（再讀一次）還記得；push 進去的也會存；都還了就刪檔', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'borrow-'));
    const file = path.join(dir, '借用中.json');
    try {
        assert.deepStrictEqual(restoreBorrowed(dir), []);
        const borrowed = [];
        trackBorrowed(borrowed);
        assert.strictEqual(fs.existsSync(file), false);
        borrowed.push({ chest: [1, 64, 2], names: ['fishing_rod'], warp: '/warp a' });
        assert.ok(fs.existsSync(file));
        assert.strictEqual(isProtectedItem('wheat'), false);

        // 模擬重開 BOT：記憶清掉，再從檔案讀回來
        trackBorrowed([]);
        fs.writeFileSync(file, JSON.stringify([{ chest: [1, 64, 2], names: ['wheat'], warp: '/warp a' }]));
        const records = restoreBorrowed(dir);
        assert.deepStrictEqual(records.map((r) => r.names), [['wheat']]);
        assert.strictEqual(isProtectedItem('wheat'), true); // 存倉不會收走
        assert.strictEqual(getBorrowed(), records);

        trackBorrowed([]);
        assert.strictEqual(fs.existsSync(file), false);
        assert.strictEqual(isProtectedItem('wheat'), false);
    } finally {
        trackBorrowed([]);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('借用紀錄：檔案壞掉當作沒借東西', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'borrow-'));
    try {
        fs.writeFileSync(path.join(dir, '借用中.json'), '{壞掉');
        assert.deepStrictEqual(restoreBorrowed(dir), []);
    } finally {
        trackBorrowed([]);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('isProtectedItem：釣竿沒借著就不留（釣上來多的存進地下倉庫），借著的時候留著', () => {
    trackBorrowed([]);
    assert.strictEqual(isProtectedItem('fishing_rod'), false);
    trackBorrowed([{ chest: [1, 64, 2], names: ['fishing_rod'], warp: null }]);
    try {
        assert.strictEqual(isProtectedItem('fishing_rod'), true);
    } finally {
        trackBorrowed([]);
    }
});
