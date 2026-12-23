// 讀根目錄的 bots.js（控制台要開哪些 BOT），檢查設定並補上預設值。
import { join } from "node:path";

export const MAX_BOTS = 2;

/**
 * @param {unknown} entries bots.js 匯出的陣列
 * @param {{defaultUsername: string, root: string, script: string}} options
 * @returns {{bots: {id: string, label: string, username: string, autoStart: boolean, retreatOnDamage: boolean|null, logDir: string|null, script: string}[], errors: string[]}}
 *   logDir 為 null 代表用預設的 logs/（第一個 BOT）
 */
export function resolveBotList(entries, { defaultUsername, root, script }) {
  const errors = [];
  if (!Array.isArray(entries) || entries.length === 0) {
    if (entries !== undefined) errors.push("bots.js 要匯出一個陣列，先用 config.js 的帳號開一個 BOT");
    entries = [{ id: "main" }];
  }
  if (entries.length > MAX_BOTS) {
    errors.push(`bots.js 寫了 ${entries.length} 個 BOT，最多同時開 ${MAX_BOTS} 個，只開前 ${MAX_BOTS} 個`);
    entries = entries.slice(0, MAX_BOTS);
  }
  const bots = [];
  const ids = new Set();
  const names = new Set();
  entries.forEach((entry, index) => {
    const label = `bots.js 第 ${index + 1} 個`;
    if (!entry || typeof entry !== "object") {
      errors.push(`${label} 不是 { id, username } 這種格式，略過`);
      return;
    }
    const id = String(entry.id ?? (index === 0 ? "main" : `bot${index + 1}`));
    if (!/^[\w-]+$/.test(id)) {
      errors.push(`${label} 的 id「${id}」只能用英文、數字、底線、減號，略過`);
      return;
    }
    const username = entry.username ?? (index === 0 ? defaultUsername : null);
    if (!username || !/^[A-Za-z0-9_]{3,16}$/.test(username)) {
      errors.push(`${label} 的 username「${username ?? ""}」不是遊戲帳號名稱（3～16 個英文、數字、底線），略過`);
      return;
    }
    if (ids.has(id)) {
      errors.push(`${label} 的 id「${id}」重複了，略過`);
      return;
    }
    if (names.has(username.toLowerCase())) {
      errors.push(`${label} 的帳號 ${username} 重複了（同一個帳號開兩個會互相擠下線），略過`);
      return;
    }
    if (entry.retreatOnDamage !== undefined && typeof entry.retreatOnDamage !== "boolean") {
      errors.push(`${label} 的 retreatOnDamage 要寫 true 或 false，先照 config.js 的設定`);
    }
    ids.add(id);
    names.add(username.toLowerCase());
    bots.push({
      id,
      label: username,
      username,
      autoStart: entry.autoStart !== false,
      // 受傷撤退：沒寫就照 config.js 的 DAMAGE_RETREAT.enabled
      retreatOnDamage: typeof entry.retreatOnDamage === "boolean" ? entry.retreatOnDamage : null,
      // 第一個 BOT 照舊寫 logs/；之後的寫 logs/帳號名稱/，記錄不會混在一起
      logDir: bots.length === 0 ? null : join(root, "logs", username),
      script
    });
  });
  return { bots, errors };
}
