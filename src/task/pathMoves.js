// 任務走位用的尋路設定：在 pathfinder 原本的走法上，多一種「有跳躍提升時往上跳 2 格」。
// pathfinder 規劃路線時一律只會往上跳 1 格，但真正走的時候是用物理模擬決定要不要跳，
// 而物理模擬有算跳躍提升，所以只要規劃時把「往上 2 格」列為可以走的一步，走的部分不用改。
const { Movements } = require('mineflayer-pathfinder');
const Move = require('mineflayer-pathfinder/lib/move');

const CARDINAL_DIRECTIONS = [{ x: -1, z: 0 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: 0, z: 1 }];

const JUMP_CONFIG = {
    // 跳躍提升 II 最高跳 2.52 格、I 只有 1.84 格，所以要 II 以上才跳 2 格（留一點餘裕）
    minLevelForTwoBlocks: 2,
    maxStepHeight: 2.2,   // 落腳處的頂面最多比現在腳下高這麼多（2 格加一點，涵蓋踩在半磚上的情況）
    jumpUp2Cost: 3        // 比平地跳 1 格（2）貴一點，有平路就不會刻意去跳
};

/** 跳躍提升等級（沒有就是 0；I 是 1、II 是 2）。 */
function jumpBoostLevel(bot) {
    const effect = bot.registry.effectsByName && bot.registry.effectsByName.JumpBoost;
    const info = effect && bot.entity && bot.entity.effects && bot.entity.effects[effect.id];
    return info ? info.amplifier + 1 : 0;
}

class TaskMovements extends Movements {
    constructor(bot, ...rest) {
        super(bot, ...rest);
        // false：不規劃「往上跳 2 格」（照那種路線走卻卡住時，改用一般走法重算）
        this.allowJumpUp2 = true;
    }

    getNeighbors(node) {
        const neighbors = super.getNeighbors(node);
        if (this.allowJumpUp2 && jumpBoostLevel(this.bot) >= JUMP_CONFIG.minLevelForTwoBlocks) {
            for (const dir of CARDINAL_DIRECTIONS) this.getMoveJumpUp2(node, dir, neighbors);
        }
        return neighbors;
    }

    /**
     * 往前一格、往上 2 格。不挖不放方塊，只看空間夠不夠：
     * 自己頭上要空 3 格（起跳到最高點時頭會頂到 +4 格附近），落腳處的腳、頭、再上一格也要空。
     */
    getMoveJumpUp2(node, dir, neighbors) {
        const floor = this.getBlock(node, dir.x, 1, dir.z); // 要踩上去的方塊
        if (!floor.physical) return;
        const passable = [
            this.getBlock(node, 0, 2, 0), this.getBlock(node, 0, 3, 0), this.getBlock(node, 0, 4, 0),
            this.getBlock(node, dir.x, 2, dir.z), this.getBlock(node, dir.x, 3, dir.z), this.getBlock(node, dir.x, 4, dir.z)
        ];
        if (passable.some((block) => !block.safe || block.physical || block.liquid)) return;
        const ground = this.getBlock(node, 0, -1, 0);
        const rise = floor.height - ground.height;
        if (rise <= 1.2 || rise > JUMP_CONFIG.maxStepHeight) return; // 1 格以內交給原本的跳法
        neighbors.push(new Move(node.x + dir.x, node.y + 2, node.z + dir.z, node.remainingBlocks, JUMP_CONFIG.jumpUp2Cost));
    }
}

module.exports = { TaskMovements, jumpBoostLevel, JUMP_CONFIG };
