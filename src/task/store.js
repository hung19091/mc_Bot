// 回基地把身上雜物存進倉儲箱（工具、牛排、釣竿會留在身上，見 core/items.js 的 isProtectedItem）。
// 任務步驟 { store: true }、規則的 storeAfter、接任務時快捷欄塞滿都會用到。
const config = require('../../config');
const { TASK_CONFIG, pause } = require('./shared');
const { storeAllItemsToSignChest } = require('../mining/storage');

/**
 * 存倉失敗時 storage 模組會自己私訊主人。
 * @returns {Promise<boolean>} 有存完回傳 true
 */
async function storeAtBase(bot, isActive) {
    console.log(`🏠 [任務] 回基地存倉：${config.WARP_BASE_COMMAND}`);
    bot.chat(config.WARP_BASE_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, isActive);
    if (!isActive()) return false;

    const stored = await storeAllItemsToSignChest(bot, config.STORAGE_SIGN_KEYWORD, () => !isActive());
    if (!isActive()) return false;
    console.log(stored ? '✅ [任務] 存倉完成' : '⚠️ [任務] 存倉沒有完成');
    return Boolean(stored);
}

module.exports = { storeAtBase };
