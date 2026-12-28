// 微軟登入出錯的說明與處理。
// minecraft-protocol 拿不到 Java 版角色資料時，一律丟「Failed to obtain profile data ..., does the account own minecraft?」，
// 但原因有兩種：
//   1. 輸入登入代碼時，瀏覽器登入的是「別的」微軟帳號（只有基岩版、沒有 Java 版）：登入快取是錯的，要刪掉重新登入
//   2. 只是暫時拿不到（Mojang 限流 429、伺服器 5xx、網路斷一下）：登入資料是好的，刪掉反而每次都要重新輸入代碼
// 所以先用快取裡的權杖自己問一次角色資料，看 HTTP 狀態再決定：404 才是真的沒有 Java 版，其他都保留登入資料、等重連。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NO_PROFILE_TEXT = 'does the account own minecraft';
const PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

/** 登入快取資料夾（minecraft-protocol 預設的 .minecraft/nmp-cache）。 */
function defaultCacheDir() {
    try {
        return path.join(require('minecraft-folder-path'), 'nmp-cache');
    } catch {
        return null;
    }
}

/** 這個帳號的登入快取檔（檔名開頭是帳號名稱 sha1 的前 6 碼，跟 prismarine-auth 一樣）。 */
function cacheFilesFor(username, dir) {
    if (!dir || !fs.existsSync(dir)) return [];
    const hash = crypto.createHash('sha1').update(username, 'binary').digest('hex').slice(0, 6);
    return fs.readdirSync(dir).filter((f) => f.startsWith(`${hash}_`) && f.endsWith('-cache.json')).map((f) => path.join(dir, f));
}

/** 快取裡的 Java 版權杖（mca-cache.json 的 mca.access_token）；沒有回傳 null。 */
function cachedJavaToken(files) {
    const file = files.find((f) => f.endsWith('_mca-cache.json'));
    if (!file) return null;
    try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        return (data && data.mca && data.mca.access_token) || null;
    } catch {
        return null;
    }
}

/**
 * 判斷拿不到角色資料的原因：
 *   'no-java'：問角色資料回 404（這個微軟帳號沒有 Java 版角色）→ 刪掉登入快取
 *   'bad-token'：權杖不能用（401/403）→ 也刪掉，重新登入
 *   'rate-limited'：429，Mojang 限流（短時間登入太多次，兩台電腦、斷線重連都會）→ 保留
 *   'temporary'：其他狀態碼、網路錯誤、快取裡沒有權杖 → 保留
 * @returns {Promise<{kind: string, status: number|null, deleted: number}>}
 */
async function diagnoseNoProfile(username, dir = defaultCacheDir(), fetchFn = globalThis.fetch) {
    const files = cacheFilesFor(username, dir);
    const token = cachedJavaToken(files);
    let status = null;
    if (token && typeof fetchFn === 'function') {
        try {
            const res = await fetchFn(PROFILE_URL, { headers: { Authorization: `Bearer ${token}` } });
            status = res.status;
        } catch {
            status = null;
        }
    }
    const kind = status === 404 ? 'no-java'
        : status === 401 || status === 403 ? 'bad-token'
            : status === 429 ? 'rate-limited'
                : 'temporary';
    let deleted = 0;
    if (kind === 'no-java' || kind === 'bad-token') {
        for (const file of files) {
            try {
                fs.unlinkSync(file);
                deleted++;
            } catch {
                // 刪不掉就算了，說明還是有用
            }
        }
    }
    return { kind, status, deleted };
}

/** 照判斷結果印說明。 */
function explain(username, { kind, status, deleted }) {
    if (kind === 'no-java') {
        console.log(`❌ [登入] ${username} 登入失敗：輸入代碼時登入的微軟帳號沒有 Java 版（可能只有基岩版），通常是瀏覽器已經登入了別的微軟帳號。`);
        console.log(`🔑 [登入] ${deleted > 0 ? '已刪掉這份錯的登入資料，' : ''}下次啟動會重新顯示登入代碼：請用無痕視窗打開網址，登入擁有 ${username} 這個 Java 版角色的微軟帳號。`);
    } else if (kind === 'bad-token') {
        console.log(`❌ [登入] ${username} 的登入權杖不能用了（HTTP ${status}），${deleted > 0 ? '已刪掉登入資料，' : ''}下次啟動會重新顯示登入代碼。`);
    } else if (kind === 'rate-limited') {
        console.log(`⏳ [登入] ${username} 暫時拿不到角色資料：Mojang 限流（HTTP 429，短時間登入太多次，例如兩台電腦同時開、一直斷線重連）。登入資料是好的，不用重新輸入代碼，等一下重連就好。`);
    } else {
        console.log(`⏳ [登入] ${username} 暫時拿不到角色資料（${status ? `HTTP ${status}` : '連不到 Mojang 或快取裡沒有權杖'}），應該只是一時的問題；登入資料保留，不用重新輸入代碼，等一下重連。`);
    }
}

/**
 * BOT 的 error 事件：是「拿不到 Java 版角色資料」就先查原因（背景進行），回傳 true（這個錯誤已經處理）。
 * @param {Error} err
 * @param {string} username config 的 BOTS／BOT_OPTIONS 帳號名稱（只拿來當快取的名字，真正登入哪個帳號看輸入代碼時的微軟帳號）
 * @param {string|null} [dir]
 * @param {Function} [fetchFn] 測試換得掉
 * @returns {boolean}
 */
function handleAuthError(err, username, dir = defaultCacheDir(), fetchFn = globalThis.fetch) {
    if (!err || !String(err.message).includes(NO_PROFILE_TEXT)) return false;
    handleAuthError.pending = diagnoseNoProfile(username, dir, fetchFn)
        .then((result) => {
            explain(username, result);
            return result;
        })
        .catch((e) => console.log(`⚠️ [登入] 查不出 ${username} 拿不到角色資料的原因：${e && e.message}`));
    return true;
}

module.exports = { handleAuthError, diagnoseNoProfile, cacheFilesFor, NO_PROFILE_TEXT };
