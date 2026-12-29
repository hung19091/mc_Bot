// 採礦模組：只負責挖掘流程，狀態一律透過 runtime callbacks 回報給 FSM。
const { goals, Movements } = require('mineflayer-pathfinder');
const { hasItem } = require('../core/items');
const { withTimeout, haltBot, errorMessage } = require('../core/utils');

const MINING_CONFIG = {
    nearbySearchDistance: 10,
    blockSearchCount: 128,      // 先多找一些，高度過濾後才不會誤判沒有泥土
    maxTargetsPerStep: 4,       // 每個 tick 最多嘗試幾個方塊，避免單一 tick 卡太久
    yDiffUpper: 1.5,
    yDiffLower: -2.5,
    maxCollectErrorsBeforeRtp: 8,
    pathTimeoutMs: 5000,
    digTimeoutMs: 5000
};

const REQUIRED_CALLBACKS = [
    'markMiningProgress',
    'setIsInWild',
    'resetCollectErrorCount',
    'incrementCollectErrorCount',
    'setTargetCount',
    'shouldInterrupt'
];

/**
 * 搜尋附近泥土，依高度差過濾後由近到遠排序。
 * @param {import('mineflayer').Bot} bot
 * @param {typeof MINING_CONFIG} cfg
 * @returns {Array<any>}
 */
function collectNearbyDirtTargets(bot, cfg) {
    if (!bot.entity || !bot.entity.position) {
        return [];
    }

    const origin = bot.entity.position;
    return bot.findBlocks({
        matching: bot.registry.blocksByName.dirt.id,
        maxDistance: cfg.nearbySearchDistance,
        count: cfg.blockSearchCount
    })
        .filter((pos) => {
            const yDiff = pos.y - origin.y;
            return yDiff <= cfg.yDiffUpper && yDiff >= cfg.yDiffLower;
        })
        .sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
        .slice(0, cfg.maxTargetsPerStep)
        .map((pos) => bot.blockAt(pos))
        .filter(Boolean);
}

async function equipShovelIfNeeded(bot) {
    if (bot.heldItem && bot.heldItem.name.includes('shovel')) {
        return;
    }

    const shovel = bot.inventory.items().find((item) => item.name.includes('shovel'));
    if (shovel) {
        try {
            await bot.equip(shovel, 'hand');
        } catch (err) { }
    }
}

function validateRuntime(runtime) {
    if (!runtime || !runtime.state) {
        throw new Error('runMineStep requires runtime.state callbacks.');
    }
    for (const name of REQUIRED_CALLBACKS) {
        if (typeof runtime.state[name] !== 'function') {
            throw new Error(`runMineStep requires runtime.state.${name}() callback.`);
        }
    }
    return runtime.state;
}

/**
 * 走到單一方塊旁並挖掘。
 * @returns {Promise<{status:'success'|'no_shovel'|'interrupted'|'failed', error?:string}>}
 */
async function mineSingleTarget(bot, block, cfg, runtimeState) {
    const label = `${block.position.x},${block.position.y},${block.position.z}`;

    try {
        if (!hasItem(bot, 'shovel')) {
            console.log('[Mine] 沒有工具，停止挖掘。');
            return { status: 'no_shovel' };
        }
        await equipShovelIfNeeded(bot);

        haltBot(bot);
        // 挖礦模式要挖開擋路的方塊：只有這段用原廠走法，走完換回平常不挖不墊的
        const previous = bot.pathfinder.movements;
        const swap = typeof bot.pathfinder.setMovements === 'function';
        if (swap) bot.pathfinder.setMovements(new Movements(bot));
        try {
            await withTimeout(
                bot.pathfinder.goto(new goals.GoalLookAtBlock(block.position, bot.world)),
                cfg.pathTimeoutMs,
                'PathTimeout'
            );
        } finally {
            if (swap && previous) bot.pathfinder.setMovements(previous);
        }
        if (runtimeState.shouldInterrupt()) {
            return { status: 'interrupted' };
        }

        await withTimeout(bot.dig(block), cfg.digTimeoutMs, 'DigTimeout');
        console.log(`[Mine] 方塊挖掘完成 ${label}`);
        runtimeState.markMiningProgress();
        return { status: 'success' };
    } catch (err) {
        if (runtimeState.shouldInterrupt()) {
            return { status: 'interrupted' };
        }
        const message = errorMessage(err);
        console.log(`[Mine] 挖方塊 ${label} 失敗: ${message}`);
        return { status: 'failed', error: message };
    } finally {
        // 逾時只會讓 race 結束，真正的尋路/挖掘要在這裡停掉
        haltBot(bot);
    }
}

/**
 * 採礦單步：搜尋目標、嘗試挖掘一個方塊並回報狀態。
 * @param {import('mineflayer').Bot} bot
 * @param {{
 *   config?: typeof MINING_CONFIG,
 *   state: {
 *     markMiningProgress: () => void,
 *     setIsInWild: (isInWild:boolean) => void,
 *     resetCollectErrorCount: () => void,
 *     incrementCollectErrorCount: () => number,
 *     setTargetCount: (count:number) => void,
 *     shouldInterrupt: () => boolean
 *   }
 * }} runtime
 * @returns {Promise<void>}
 */
async function runMineStep(bot, runtime) {
    const runtimeState = validateRuntime(runtime);
    const cfg = runtime.config || MINING_CONFIG;
    const targets = collectNearbyDirtTargets(bot, cfg);

    // 回報目標數量給 FSM（供 shouldRtpForMiningStuck 判斷）
    runtimeState.setTargetCount(targets.length);

    for (const target of targets) {
        if (runtimeState.shouldInterrupt()) {
            return;
        }

        const result = await mineSingleTarget(bot, target, cfg, runtimeState);
        if (result.status === 'success') {
            runtimeState.resetCollectErrorCount();
            return;
        }
        if (result.status === 'interrupted') {
            return;
        }
        if (result.status === 'no_shovel') {
            runtimeState.setIsInWild(false);
            return;
        }
    }

    const collectErrorCount = runtimeState.incrementCollectErrorCount();
    if (collectErrorCount >= cfg.maxCollectErrorsBeforeRtp) {
        console.log('⚠️ [Mine] 連續採集異常，切換到新地點 /rtp。');
        runtimeState.setIsInWild(false);
        runtimeState.resetCollectErrorCount();
    }
}

module.exports = {
    MINING_CONFIG,
    runMineStep
};
