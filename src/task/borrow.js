// 向箱子借東西：任務開始時從任務點旁的箱子拿釣竿、飼料…，任務結束後放回同一個箱子。
// 拿的時候記下「哪個箱子、哪些物品」，歸還時把身上這些物品全部放回去（用掉的就算了）。
const { Vec3 } = require('vec3');
const { runChestTransaction } = require('../mining/signChest');
const { sleep, errorMessage } = require('../core/utils');

const BORROW_CONFIG = {
    searchDistance: 6,      // 沒寫箱子座標時，在 BOT 附近這個距離內找最近的箱子
    returnMaxDistance: 32,  // 歸還時離箱子超過這個距離（例如被傳走了）就不走回去
    actionPauseMs: 300
};

const CONTAINER_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);

const countItems = (bot, name) => bot.inventory.items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);

/**
 * 找要借東西的箱子：有寫座標就用那格，沒寫就找 BOT 附近最近的箱子或木桶。
 * @returns {any|null}
 */
function findBorrowChest(bot, chestPos) {
    if (chestPos) {
        const block = bot.blockAt(new Vec3(...chestPos));
        return block && CONTAINER_NAMES.has(block.name) ? block : null;
    }
    const ids = [...CONTAINER_NAMES].map((name) => bot.registry.blocksByName[name]?.id).filter((id) => id !== undefined);
    const [position] = bot.findBlocks({ matching: ids, maxDistance: BORROW_CONFIG.searchDistance, count: 1 });
    return position ? bot.blockAt(position) : null;
}

/**
 * 從箱子拿出指定物品。count 沒寫就整箱的這些物品都拿。
 * 箱子找不到或一件都沒有時丟出錯誤（任務步驟失敗，1 分鐘後重來）。
 * @param {import('mineflayer').Bot} bot
 * @param {{names: string[], chest?: number[], count?: number}} options
 * @param {() => boolean} isActive
 * @returns {Promise<{chest: number[], names: string[]}|null>} 借用紀錄；任務停止時為 null
 */
async function takeFromChest(bot, { names, chest: chestPos, count }, isActive) {
    const chestBlock = findBorrowChest(bot, chestPos);
    if (!chestBlock) {
        throw new Error(chestPos
            ? `(${chestPos.join(', ')}) 不是箱子或木桶`
            : `附近 ${BORROW_CONFIG.searchDistance} 格內找不到箱子`);
    }

    const before = new Map(names.map((name) => [name, countItems(bot, name)]));
    let empty = false;
    const result = await runChestTransaction(bot, chestBlock, {
        label: '拿取',
        isCancelled: () => !isActive(),
        isDone: () => names.some((name) => countItems(bot, name) > before.get(name)),
        work: async (container) => {
            const stacks = container.containerItems().filter((item) => names.includes(item.name));
            if (stacks.length === 0) {
                empty = true;
                return '箱子裡沒有';
            }
            const totals = new Map();
            for (const item of stacks) totals.set(item.type, { name: item.name, count: (totals.get(item.type)?.count ?? 0) + item.count });
            for (const [type, { name, count: available }] of totals) {
                const amount = Math.min(count ?? available, available);
                console.log(`📥 [拿取] 從箱子拿 ${name} x${amount}`);
                await container.withdraw(type, null, amount);
                await sleep(BORROW_CONFIG.actionPauseMs);
            }
            return undefined;
        }
    });

    if (result.reason === 'cancelled') return null;
    if (!result.ok) {
        throw new Error(empty ? `箱子裡沒有 ${names.join('、')}` : `從箱子拿 ${names.join('、')} 失敗（${result.reason}）`);
    }
    const { x, y, z } = chestBlock.position;
    return { chest: [x, y, z], names };
}

/**
 * 把借來的東西放回原本的箱子。失敗只印出來，不影響任務流程。
 * @param {import('mineflayer').Bot} bot
 * @param {{chest: number[], names: string[]}[]} records
 * @param {() => boolean} isActive
 * @returns {Promise<string[]>} 沒能放回去的說明（全部成功為空陣列）
 */
async function returnToChests(bot, records, isActive) {
    const problems = [];
    for (const record of records) {
        if (!isActive()) return problems;
        const names = record.names.filter((name) => countItems(bot, name) > 0);
        if (names.length === 0) continue; // 全部用完了（例如釣竿釣到壞）

        const label = `${names.join('、')} → 箱子 (${record.chest.join(', ')})`;
        if (bot.entity.position.distanceTo(new Vec3(...record.chest)) > BORROW_CONFIG.returnMaxDistance) {
            problems.push(`${label}：離箱子太遠`);
            continue;
        }
        const chestBlock = findBorrowChest(bot, record.chest);
        if (!chestBlock) {
            problems.push(`${label}：箱子不見了`);
            continue;
        }

        try {
            const result = await runChestTransaction(bot, chestBlock, {
                label: '歸還',
                isCancelled: () => !isActive(),
                isDone: () => names.every((name) => countItems(bot, name) === 0),
                work: async (container) => {
                    for (const item of bot.inventory.items().filter((entry) => names.includes(entry.name))) {
                        await container.deposit(item.type, null, item.count);
                        await sleep(BORROW_CONFIG.actionPauseMs);
                    }
                    return undefined;
                }
            });
            if (result.ok) console.log(`📤 [歸還] 已放回：${label}`);
            else if (result.reason !== 'cancelled') problems.push(`${label}：${result.reason}（箱子可能滿了）`);
        } catch (err) {
            problems.push(`${label}：${errorMessage(err)}`);
        }
    }
    return problems;
}

module.exports = { takeFromChest, returnToChests, findBorrowChest, BORROW_CONFIG };
