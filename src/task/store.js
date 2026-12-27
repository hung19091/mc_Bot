// 回基地把身上雜物存進倉儲箱（有設定分類倉儲就先去分類，見 src/sort/sortItems.js）（工具、牛排、釣竿會留在身上，見 core/items.js 的 isProtectedItem）。
// 任務步驟 { store: true }、規則的 storeAfter、接任務時快捷欄塞滿都會用到。
const config = require('../../config');
const { warpHome } = require('./home');
const { notifyMaster } = require('../core/utils');
const { storeAllItemsToSignChest } = require('../mining/storage');
const sorter = require('../sort/sortItems'); // 用 sorter.xxx 呼叫，測試才換得掉

/**
 * 存倉失敗時 storage 模組會自己私訊主人。
 * @returns {Promise<boolean>} 有存完回傳 true
 */
async function storeAtBase(bot, isActive) {
    // 有設定分類倉儲（sortsetup 或 config 的 SORT.ORIGIN）就先去地下倉儲區分類；沒分完才回基地塞倉儲區箱子。
    // 這台電腦還沒有設定（換電腦）就先自動 sortsetup 一次
    if (sorter.sortEnabled() || await sorter.autoSetup(bot, isActive)) {
        const sorted = await sorter.sortInventory(bot, isActive);
        if (!isActive()) return false;
        if (sorted.ok) {
            console.log('✅ [任務] 分類倉儲完成');
            // 分類完回家（基地）：接任務、之後的流程都從家裡開始；留在倉儲區接任務會左鍵點到羊毛地板
            await warpHome(bot, isActive, { command: config.TASK_HOME_COMMAND || config.WARP_BASE_COMMAND, label: '分類完回家' });
            return isActive();
        }
        console.log(`⚠️ [任務] 分類倉儲沒做完：${sorted.reason}，剩下的回基地存倉儲區`);
        if (sorted.reason !== 'cancelled') notifyMaster(bot, `⚠️ 分類倉儲沒做完，改回基地塞倉儲區：${sorted.reason}`);
    }
    // 沒到也照樣找倉儲區告示牌，找不到時 storage 模組會私訊主人 BOT 在哪
    await warpHome(bot, isActive, { command: config.WARP_BASE_COMMAND, label: '回基地存倉' });
    if (!isActive()) return false;

    const stored = await storeAllItemsToSignChest(bot, config.STORAGE_SIGN_KEYWORD, () => !isActive());
    if (!isActive()) return false;
    console.log(stored ? '✅ [任務] 存倉完成' : '⚠️ [任務] 存倉沒有完成');
    return Boolean(stored);
}

module.exports = { storeAtBase };
