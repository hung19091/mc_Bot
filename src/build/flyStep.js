// 建築用飛行的「一步」：速度照原版飛行物理算（flight.js 的 flightTick），但方向永遠直直朝航點、到了就停。
//
// 為什麼不直接用 flightTick 的位移：原版飛行沒有煞車，按一下前進鍵就會滑行約 1 格才停。
// 要移動不到 1 格時（例如站在兩個方塊中間，先移到格子正中央），會滑過頭撞到旁邊的方塊。
// 比原版預測的走得少、停得快，伺服器不會管（它只檢查走太快、穿牆），所以這裡直接在航點停下。
const { Vec3 } = require('vec3');
const { flightTick } = require('../task/flight');

const ZERO = new Vec3(0, 0, 0);

/**
 * 從 position 往 point 飛一個 tick。
 * @param {Vec3} position 現在腳的位置
 * @param {Vec3} velocity 上一步回傳的速度（剛起飛給 0）
 * @param {Vec3} point 航點
 * @returns {{next: Vec3, velocity: Vec3, arrived: boolean}}
 */
function stepToward(position, velocity, point) {
    const toPoint = point.minus(position);
    const distance = toPoint.norm();
    if (distance < 1e-6) return { next: point.clone(), velocity: ZERO.clone(), arrived: true };
    const direction = toPoint.scaled(1 / distance);
    // 只保留朝航點方向的速度（上一段轉彎留下的側向速度不要，免得偏出格子中央）
    const along = Math.max(0, velocity.dot(direction));
    const tick = flightTick(position, direction.scaled(along), point);
    const speed = Math.max(tick.move.norm(), 0.01); // 最後滑行越來越慢，至少走一點，免得停在航點前面不動
    if (speed >= distance) return { next: point.clone(), velocity: ZERO.clone(), arrived: true };
    return { next: position.plus(direction.scaled(speed)), velocity: direction.scaled(tick.velocity.norm()), arrived: false };
}

module.exports = { stepToward };
