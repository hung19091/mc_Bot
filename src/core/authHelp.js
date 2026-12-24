// 微軟登入出錯的說明與處理。最常見：輸入登入代碼時，瀏覽器登入的是「別的」微軟帳號（只有基岩版、沒有 Java 版），
// 登入資料存進快取後，之後每次啟動都拿這份錯的登入，一直失敗。遇到時刪掉這個帳號的登入快取，下次啟動重新顯示登入代碼。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NO_PROFILE_TEXT = 'does the account own minecraft';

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

/**
 * BOT 的 error 事件：是「這個微軟帳號沒有 Java 版」就印說明、刪掉登入快取，回傳 true。
 * @param {Error} err
 * @param {string} username config 的 BOTS／BOT_OPTIONS 帳號名稱（只拿來當快取的名字，真正登入哪個帳號看輸入代碼時的微軟帳號）
 * @param {string|null} [dir]
 */
function handleAuthError(err, username, dir = defaultCacheDir()) {
    if (!err || !String(err.message).includes(NO_PROFILE_TEXT)) return false;
    const files = cacheFilesFor(username, dir);
    for (const file of files) {
        try {
            fs.unlinkSync(file);
        } catch {
            // 刪不掉就算了，下面的說明還是有用
        }
    }
    console.log(`❌ [登入] ${username} 登入失敗：輸入代碼時登入的微軟帳號沒有 Java 版（可能只有基岩版），通常是瀏覽器已經登入了別的微軟帳號。`);
    console.log(`🔑 [登入] ${files.length > 0 ? '已刪掉這份錯的登入資料，' : ''}下次啟動會重新顯示登入代碼：請用無痕視窗打開網址，登入擁有 ${username} 這個 Java 版角色的微軟帳號。`);
    return true;
}

module.exports = { handleAuthError, cacheFilesFor, NO_PROFILE_TEXT };
