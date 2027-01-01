// 防摔傷（config.NO_FALL，跟 Wurst 這類 Mod 的 NoFall 一樣，廢土不擋）：
//   伺服器是照玩家回報的移動封包算摔落距離：沒站在地上時往下掉多少就累積多少，回報「站在地上」那一下才結算扣血。
//   往下掉超過 triggerBlocks 格時，送出去的那個移動封包改成「站在地上」，伺服器把距離歸零（不到 3 格不扣血）。
// 1/1 08:16 HIRO_QQX 在終界被打兩下後還在往下掉，受傷撤退的 /rtp 把它傳走，伺服器沒把累積的摔落距離清掉，
// 落地 0.5 秒就「fell from a high place」。
const NO_FALL_DEFAULTS = {
    enabled: true,
    triggerBlocks: 2 // 離開地面後比最高點低這麼多格，就回報一次站在地上（原版超過 3 格才扣血）
};

const MOVE_PACKETS = new Set(['position', 'position_look']);

function noFallSettings() {
    let config = {};
    try {
        config = require('../../config');
    } catch {
        config = {};
    }
    return { ...NO_FALL_DEFAULTS, ...(config.NO_FALL || {}) };
}

/**
 * 包住 bot._client.write：移動封包往下掉超過 triggerBlocks 格就改成站在地上。
 * @returns {{remove: () => void, spoofed: () => number}}
 */
function installNoFall(bot, options = {}) {
    const settings = { ...noFallSettings(), ...(options.settings || {}) };
    const client = bot._client;
    if (!settings.enabled || !client || typeof client.write !== 'function') return { remove: () => { }, spoofed: () => 0 };
    const originalWrite = client.write;
    let peakY = null; // 離開地面後的最高點（伺服器從這裡開始算摔落距離）
    let count = 0;

    client.write = function (name, params, ...rest) {
        if (MOVE_PACKETS.has(name) && params && Number.isFinite(params.y)) {
            if (params.onGround) {
                peakY = null;
            } else {
                if (peakY === null || params.y > peakY) peakY = params.y;
                if (peakY - params.y > settings.triggerBlocks) {
                    params = { ...params, onGround: true, flags: { ...(params.flags || {}), onGround: true } };
                    peakY = params.y;
                    count += 1;
                }
            }
        }
        return originalWrite.call(this, name, params, ...rest);
    };
    // 被伺服器傳送（/rtp、/warp、拉回）：位置整個換掉，從新位置重新算
    const onForcedMove = () => { peakY = null; };
    bot.on('forcedMove', onForcedMove);
    console.log(`🪂 [防摔傷] 已開啟：往下掉超過 ${settings.triggerBlocks} 格就回報站在地上`);
    return {
        spoofed: () => count,
        remove: () => {
            if (client.write !== originalWrite) client.write = originalWrite;
            bot.removeListener('forcedMove', onForcedMove);
        }
    };
}

module.exports = { installNoFall, noFallSettings, NO_FALL_DEFAULTS };
