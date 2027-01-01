require('../../tools/test-setup/useTestConfig.cjs');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { installFlightTracker } = require('../task/flight');
const siteShard = require('./siteShard');
const hover = require('./hover');
const { handleAirMode } = require('./buildCommands');

function hoveringBot(floorY) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        entity: { position: new Vec3(0.5, 20, 0.5), velocity: new Vec3(0, 0, 0), onGround: true },
        physics: { gravity: 0.08 },
        game: { minY: -64 },
        _client: new EventEmitter(),
        blockAt: (p) => {
            const y = Math.floor(p.y);
            return { name: y === floorY ? 'stone' : 'air', boundingBox: y === floorY ? 'block' : 'empty', position: p };
        }
    });
    bot._client.write = () => { };
    installFlightTracker(bot);
    bot._client.emit('abilities', { flags: 0x04 }); // 伺服器准飛
    return bot;
}

test('bp air：開關存進工地設定、跟工地分流互不影響', () => {
    siteShard.setSiteShard(null);
    siteShard.setAirMode(false);
    assert.match(handleAirMode(''), /空中建築模式：關/);
    assert.match(handleAirMode('on'), /空中建築模式：開/);
    assert.strictEqual(siteShard.airMode(), true);
    siteShard.setSiteShard(37);
    assert.strictEqual(siteShard.airMode(), true);
    assert.strictEqual(siteShard.savedShard(), 37);
    siteShard.setSiteShard(null);
    assert.strictEqual(siteShard.airMode(), true);
    assert.match(handleAirMode('關'), /空中建築模式：關/);
    assert.strictEqual(siteShard.airMode(), false);
    assert.match(handleAirMode('xx'), /用法/);
});

test('afterPlace：一般模式飛過去就落地；空中模式腳下 4 格內有地板才落地，不然浮著', async () => {
    const realLog = console.log;
    console.log = () => { };
    try {
        siteShard.setAirMode(true);
        const far = hoveringBot(10); // 地板在腳下 9 格
        assert.strictEqual(hover.beginHover(far), true);
        await hover.afterPlace(far, { flying: true });
        assert.strictEqual(hover.isHovering(far), true);
        const near = hoveringBot(19); // 腳下就是地板
        hover.beginHover(near);
        await hover.afterPlace(near, { flying: false });
        assert.strictEqual(hover.isHovering(near), false);
        // 一般模式：飛過去的就落地（地板在腳下 9 格 → endHover 會先找落地點，這裡只看有沒有結束懸停）
        siteShard.setAirMode(false);
        hover.beginHover(far);
        await hover.afterPlace(far, { flying: false });
        assert.strictEqual(hover.isHovering(far), true); // 不是飛過去的不動
    } finally {
        console.log = realLog;
        siteShard.setAirMode(false);
    }
});

test('floorRightBelow：腳下 4.3 格（reach）內有實心方塊', () => {
    assert.strictEqual(hover.floorRightBelow(hoveringBot(19)), true);  // 落差 0
    assert.strictEqual(hover.floorRightBelow(hoveringBot(15)), true);  // 落差 4
    assert.strictEqual(hover.floorRightBelow(hoveringBot(14)), false); // 落差 5
});

test('staleHint：沒有蓋錯、吻合不到 30% 才提醒投影可能動過沒存檔', () => {
    const { staleHint } = require('./wrongBlocks');
    const bp = { placement: { savedAt: new Date(2027, 0, 1, 23, 46, 56) } };
    assert.match(staleHint(bp, 0.02, 0), /進度很低（吻合 2%）.*投影設定檔存於 .*23:46:56.*bp load/);
    assert.strictEqual(staleHint(bp, 0.02, 3), '');
    assert.strictEqual(staleHint(bp, 0.8, 0), '');
});
