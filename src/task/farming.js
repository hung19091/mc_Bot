// 骨粉流定點採收：站在固定位置，作物一長（metadata > 0）就隔空採收。
// 什麼時候停由任務系統決定（看側邊欄進度），這裡只負責一直採。
const { Vec3 } = require('vec3');
const { goals: { GoalBlock }, Movements } = require('mineflayer-pathfinder');

const FARM_CONFIG = {
    tickMs: 200,
    maxDriftBlocks: 2.0, // 被推離站立點超過這個距離才走回去
    lookEveryTicks: 5,
    logEveryTicks: 15
};

let farmInterval = null;

/**
 * @param {import('mineflayer').Bot} bot
 * @param {string} cropName 方塊名稱（包含比對），例如 potato
 * @param {{at: number[], standAt?: number[]|null}} options at：作物座標；standAt：站立點（被推走時走回來）
 * @returns {boolean} 是否成功啟動
 */
function startFarmingLoop(bot, cropName, { at, standAt = null }) {
    stopFarmingLoop();
    if (!Array.isArray(at) || at.length !== 3) {
        console.log('❌ [定點農夫] 設定缺少作物座標 at: [x, y, z]');
        return false;
    }

    const targetPos = new Vec3(at[0], at[1], at[2]);
    const standPos = standAt ? new Vec3(standAt[0] + 0.5, standAt[1], standAt[2] + 0.5) : null;
    let ticks = 0;
    let busy = false; // 上一次採收還沒結束時不重複下指令

    console.log(`🌱 [定點農夫] 開始定點採收【${cropName}】(${at.join(', ')})`);

    farmInterval = setInterval(async () => {
        if (busy) return;
        ticks += 1;

        if (standPos && bot.entity.position.distanceTo(standPos) > FARM_CONFIG.maxDriftBlocks) {
            if (!bot.pathfinder.isMoving()) {
                console.log('⚠️ [定點農夫] 被推離站立點，走回去...');
                const movements = new Movements(bot);
                movements.canDig = false;
                bot.pathfinder.setMovements(movements);
                bot.pathfinder.setGoal(new GoalBlock(standAt[0], standAt[1], standAt[2]));
            }
            return;
        }

        if (ticks % FARM_CONFIG.lookEveryTicks === 0) {
            bot.lookAt(targetPos.offset(0.5, 0.3, 0.5), true).catch(() => { });
        }

        const block = bot.blockAt(targetPos);
        if (ticks % FARM_CONFIG.logEveryTicks === 0 && block) {
            console.log(`🔍 [定點農夫] 目標方塊【${block.name}】metadata=${block.metadata}`);
        }
        // 空氣代表剛採完還沒長，等下一輪
        if (!block || !block.name.includes(cropName) || block.metadata <= 0) return;

        busy = true;
        try {
            if (bot.pathfinder.isMoving()) bot.pathfinder.setGoal(null);
            await bot.dig(block, true); // true：不檢查視線，隔空採收
            console.log(`⚡ [定點農夫] 採收 ${block.name}`);
        } catch (err) {
            // 挖到一半方塊變了之類的，下一輪再試
        } finally {
            busy = false;
        }
    }, FARM_CONFIG.tickMs);
    return true;
}

function stopFarmingLoop() {
    if (!farmInterval) return;
    clearInterval(farmInterval);
    farmInterval = null;
    console.log('🛑 [定點農夫] 已停止定點採收。');
}

module.exports = { startFarmingLoop, stopFarmingLoop };
