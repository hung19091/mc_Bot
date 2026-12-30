const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquireStorageLock, lockPath } = require('./storageLock');

const tempMap = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sortlock-')), 'storage-map.json');
const writeHolder = (mapFile, info) => fs.writeFileSync(lockPath(mapFile), JSON.stringify(info));

test('倉儲鎖：沒人用就拿到，放掉後鎖檔刪掉；同一支程式重複拿不會自己卡自己', async () => {
    const file = tempMap();
    const a = await acquireStorageLock(file, { owner: 'A', label: '存倉', waitMs: 0 });
    assert.ok(a.release);
    assert.strictEqual(JSON.parse(fs.readFileSync(lockPath(file), 'utf8')).owner, 'A');
    const b = await acquireStorageLock(file, { owner: 'A', label: '任務拿', waitMs: 0 });
    assert.ok(b.release, '同一支程式裡又叫一次要直接過');
    b.release();
    assert.ok(fs.existsSync(lockPath(file)), '外層還在用，鎖不能放掉');
    a.release();
    assert.ok(!fs.existsSync(lockPath(file)));
});

test('倉儲鎖：另一支還開著的程式在用 → 等，等太久回傳 busy（說是誰）', async () => {
    const file = tempMap();
    writeHolder(file, { pid: process.ppid, owner: 'HIRO_QQX', label: '分類', at: Date.now() });
    const waits = [];
    const result = await acquireStorageLock(file, { owner: 'HIRO_NAGA', waitMs: 50, pollMs: 10, onWait: (h) => waits.push(h.owner) });
    assert.strictEqual(result.busy.owner, 'HIRO_QQX');
    assert.deepStrictEqual(waits, ['HIRO_QQX'], '等待只印一次');
});

test('倉儲鎖：對方用完（鎖檔刪掉）就輪到我', async () => {
    const file = tempMap();
    writeHolder(file, { pid: process.ppid, owner: 'HIRO_QQX', at: Date.now() });
    setTimeout(() => fs.unlinkSync(lockPath(file)), 30);
    const result = await acquireStorageLock(file, { owner: 'HIRO_NAGA', waitMs: 2000, pollMs: 10 });
    assert.ok(result.release);
    result.release();
});

test('倉儲鎖：那支程式已經關了、或很久沒更新 → 當作沒人在用', async () => {
    const dead = tempMap();
    writeHolder(dead, { pid: 999999999, owner: 'HIRO_QQX', at: Date.now() });
    const a = await acquireStorageLock(dead, { owner: 'HIRO_NAGA', waitMs: 0 });
    assert.ok(a.release);
    a.release();

    const stale = tempMap();
    writeHolder(stale, { pid: process.ppid, owner: 'HIRO_QQX', at: Date.now() - 10 * 60 * 1000 });
    const b = await acquireStorageLock(stale, { owner: 'HIRO_NAGA', waitMs: 0 });
    assert.ok(b.release);
    b.release();
});

test('倉儲鎖：等的時候被停掉 → cancelled', async () => {
    const file = tempMap();
    writeHolder(file, { pid: process.ppid, owner: 'HIRO_QQX', at: Date.now() });
    const result = await acquireStorageLock(file, { owner: 'HIRO_NAGA', isActive: () => false, waitMs: 5000, pollMs: 10 });
    assert.deepStrictEqual(result, { cancelled: true });
});
