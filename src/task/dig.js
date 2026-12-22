// 破壞方塊（dig 步驟）：在起點附近挖指定方塊，直到任務系統叫停。給「破壞 ○○」「合成物品時消耗 ○○」這類
// 方塊到處都有的任務用：可以邊挖邊合成（craft）、附近挖完就隨機傳送換地方（rtp）。
// 收穫農作物請用 harvest：農田不會到處都有，不能 rtp。
// 鎬子挖壞了不徒手硬挖（慢、而且不掉東西）：停下來讓任務模式回基地補給，再從第一步重來。
// 找方塊、走過去、換工具、挖、確認被擋下都和 harvest 共用 harvest.js 的引擎，所以兩者不會同時執行。
const harvest = require('./harvest');

/**
 * @param {import('mineflayer').Bot} bot
 * @param {{blocks: string[], radius?: number, maxDepth?: number, craft?: string, rtp?: boolean|string}} options
 *   radius：以起點為中心的搜尋半徑；maxDepth：最多挖到腳下幾格深；
 *   craft：挖完撿掉落物，材料夠就合成這個物品；rtp：附近挖完或一直失敗就隨機傳送
 * @returns {boolean} 設定正確並啟動時回傳 true
 */
function startDigLoop(bot, { blocks, radius = 16, maxDepth, craft, rtp }) {
    return harvest.startHarvestLoop(bot, { blocks, radius, maxDepth, craft, rtp, mode: '破壞方塊', requireTool: true });
}

function stopDigLoop() {
    harvest.stopHarvestLoop();
}

module.exports = { startDigLoop, stopDigLoop };
