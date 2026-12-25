// 物品中文名稱的備用來源：這台電腦沒裝遊戲（例如只拿來掛機的筆電）找不到啟動器的 zh_tw.json 時，
// 照啟動器的做法從 Mojang 官方資源伺服器下載一份，存在專案的 cache/zh_tw.json（不進 git，每台電腦自己下載）。
// 只連 Mojang 的網址（piston-meta.mojang.com、resources.download.minecraft.net），不送任何使用者資料。
const fs = require('fs');
const path = require('path');

const LANG_CACHE = {
    file: path.join(__dirname, '..', '..', 'cache', 'zh_tw.json'),
    manifestUrl: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    resourceUrl: 'https://resources.download.minecraft.net',
    timeoutMs: 20000
};

async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(LANG_CACHE.timeoutMs) });
    if (!res.ok) throw new Error(`${url} 回應 ${res.status}`);
    return res.json();
}

/** 已經下載過的話回傳檔案路徑，沒有回傳 null。 */
function cachedLangFile(file = LANG_CACHE.file) {
    return fs.existsSync(file) ? file : null;
}

/**
 * 下載 zh_tw.json 到 cache/（已經有就不下載）。版本用 version（例如 1.20.4），找不到用最新正式版。
 * @param {string} [version]
 * @returns {Promise<string>} 檔案路徑
 */
async function downloadLangFile(version, { file = LANG_CACHE.file, fetchJson = getJson } = {}) {
    if (cachedLangFile(file)) return file;
    const manifest = await fetchJson(LANG_CACHE.manifestUrl);
    const entry = manifest.versions.find((v) => v.id === version) || manifest.versions.find((v) => v.id === manifest.latest.release);
    if (!entry) throw new Error('版本清單裡找不到可用的版本');
    const versionJson = await fetchJson(entry.url);
    const index = await fetchJson(versionJson.assetIndex.url);
    const object = index.objects && index.objects['minecraft/lang/zh_tw.json'];
    if (!object) throw new Error(`${entry.id} 的資源清單裡沒有 zh_tw.json`);
    const lang = await fetchJson(`${LANG_CACHE.resourceUrl}/${object.hash.slice(0, 2)}/${object.hash}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(lang), 'utf8');
    fs.renameSync(tmp, file);
    return file;
}

module.exports = { LANG_CACHE, cachedLangFile, downloadLangFile };
