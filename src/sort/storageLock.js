// 地下倉儲鎖：同一台電腦開兩隻 BOT（不同程式）時，同一時間只讓一隻進倉儲。
// 兩隻一起分類會互相搶：另一隻剛放在地上裝東西的界伏盒，會被當成「之前沒敲回來的」敲走撿走；
// 倉儲清單（storage-map.json）也會被兩邊各自存檔蓋掉。
// 鎖是倉儲清單旁邊的 .lock 檔，記著哪隻 BOT（程式 PID、帳號）在用；用的時候每 30 秒更新一次時間。
// 那支程式已經關掉、或超過 3 分鐘沒更新（程式卡死）就當作沒人在用。
// 同一支程式裡重複拿鎖（行程裡面又叫一次）直接過，不會自己卡自己。
// 只管同一台電腦：筆電上的 BOT 用的是筆電自己的檔案，管不到。
const fs = require('fs');

const LOCK_TIMING = { staleMs: 3 * 60 * 1000, heartbeatMs: 30 * 1000 };

const held = new Map(); // 鎖檔 → { depth, timer }

const lockPath = (mapFile) => `${mapFile}.lock`;

function readLock(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        return null;
    }
}

function processAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
}

/** 現在是誰在用（沒人、過期、程式已經關了、是自己 → null）。 */
function currentHolder(file, now = Date.now()) {
    const info = readLock(file);
    if (!info || info.pid === process.pid) return null;
    if (!processAlive(info.pid) || !(now - info.at < LOCK_TIMING.staleMs)) return null;
    return info;
}

/** 試著拿鎖：拿到回傳 null，不然回傳正在用的那隻的資料。 */
function tryLock(file, owner, label) {
    const entry = held.get(file);
    if (entry) {
        entry.depth += 1;
        return null;
    }
    const body = () => JSON.stringify({ pid: process.pid, owner, label, at: Date.now() });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            fs.writeFileSync(file, body(), { flag: 'wx' });
            const timer = setInterval(() => {
                try {
                    fs.writeFileSync(file, body());
                } catch (err) { /* 下次再更新 */ }
            }, LOCK_TIMING.heartbeatMs);
            if (typeof timer.unref === 'function') timer.unref();
            held.set(file, { depth: 1, timer });
            return null;
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;
            const holder = currentHolder(file);
            if (holder) return holder;
            // 過期、程式已經關了、或是這支程式上次沒放掉：刪掉重拿
            try {
                fs.unlinkSync(file);
            } catch (e) { /* 別人剛好刪了 */ }
        }
    }
    return readLock(file) || { owner: '?' };
}

function unlock(file) {
    const entry = held.get(file);
    if (!entry) return;
    entry.depth -= 1;
    if (entry.depth > 0) return;
    clearInterval(entry.timer);
    held.delete(file);
    const info = readLock(file);
    if (info && info.pid === process.pid) {
        try {
            fs.unlinkSync(file);
        } catch (err) { /* 已經沒了 */ }
    }
}

/**
 * 拿倉儲鎖，別的 BOT 在用就等（最多 waitMs）。
 * @returns {Promise<{release: Function} | {busy: object} | {cancelled: true}>}
 */
async function acquireStorageLock(mapFile, { owner, label, isActive = () => true, waitMs, pollMs = 3000, onWait = () => {} }) {
    const file = lockPath(mapFile);
    const deadline = Date.now() + waitMs;
    let told = false;
    for (;;) {
        const holder = tryLock(file, owner, label);
        if (!holder) return { release: () => unlock(file) };
        if (!isActive()) return { cancelled: true };
        if (Date.now() >= deadline) return { busy: holder };
        if (!told) {
            onWait(holder);
            told = true;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
    }
}

module.exports = { acquireStorageLock, lockPath, currentHolder, LOCK_TIMING };
