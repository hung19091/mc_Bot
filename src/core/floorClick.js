// 「蹲下左鍵點方塊」（接任務、廢土堆疊）要點哪一格：只點夠硬的方塊。
// 左鍵是送「開始挖」再馬上「取消」，原版不會挖掉；但在廢土實際發生過：地下倉儲區的黑色羊毛地板被接任務的左鍵挖掉，
// BOT 掉進洞裡、還把羊毛撿走。羊毛、地毯、玻璃、沙、泥土這種軟的（硬度小於 minHardness）就不點，
// 改點旁邊硬的方塊，或回家再點。
const { Vec3 } = require('vec3');

const FLOOR_CLICK = {
    minHardness: 1,   // 石頭 1.5、界伏盒 2、木板 2、箱子 2.5 可以；羊毛 0.8、泥土 0.5、玻璃 0.3、地毯 0.1 不點
    reach: 4          // 找旁邊可以點的方塊，最遠幾格（眼睛到方塊中心）
};

/** 這格可以安全左鍵：完整方塊、夠硬（基岩這種挖不掉的硬度是 -1，也算安全）。 */
function isSafeToClick(block) {
    if (!block || block.boundingBox !== 'block') return false;
    return block.hardness < 0 || block.hardness >= FLOOR_CLICK.minHardness;
}

/** 方塊的說明：名稱和硬度（寫進小黑窗用）。 */
const describeBlock = (block) => (block ? `${block.name}（硬度 ${block.hardness}）` : '沒有方塊');

/**
 * 找身邊可以安全左鍵的方塊：先找腳下那層（腳正下方、旁邊一圈），再找搆得到的其他方塊（例如箱子、牆）。
 * @returns {import('prismarine-block').Block | null}
 */
function findSafeClickBlock(bot) {
    const feet = bot.entity.position;
    const eye = feet.offset(0, 1.62, 0);
    const below = Math.floor(feet.y - 0.01);
    const fx = Math.floor(feet.x);
    const fz = Math.floor(feet.z);
    const inReach = (block) => eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= FLOOR_CLICK.reach;
    // 腳下那層，近的先
    const ring = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) ring.push([dx, dz]);
    ring.sort((a, b) => (a[0] ** 2 + a[1] ** 2) - (b[0] ** 2 + b[1] ** 2));
    for (const [dx, dz] of ring) {
        const block = bot.blockAt(new Vec3(fx + dx, below, fz + dz));
        if (isSafeToClick(block) && inReach(block)) return block;
    }
    // 其他高度（腳那層、頭那層的牆或箱子）
    for (const dy of [0, 1]) {
        for (const [dx, dz] of ring) {
            const block = bot.blockAt(new Vec3(fx + dx, below + 1 + dy, fz + dz));
            if (isSafeToClick(block) && inReach(block)) return block;
        }
    }
    return null;
}

module.exports = { isSafeToClick, findSafeClickBlock, describeBlock, FLOOR_CLICK };
