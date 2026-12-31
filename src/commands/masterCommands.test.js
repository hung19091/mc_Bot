const test = require('node:test');
const assert = require('node:assert');
const fsm = require('../mining/fsm');
const taskManager = require('../task/taskManager');
const store = require('../task/store');
const { storeNow } = require('./masterCommands');

function stubs({ mining = false, task = false } = {}) {
    const calls = [];
    const saved = {
        running: fsm.state.isLoopRunning,
        requestStorage: fsm.requestStorage,
        isTaskLoopRunning: taskManager.isTaskLoopRunning,
        startTaskLoop: taskManager.startTaskLoop,
        stopTaskLoop: taskManager.stopTaskLoop,
        startLoop: fsm.startLoop,
        storeAtBase: store.storeAtBase
    };
    let taskRunning = task;
    fsm.state.isLoopRunning = mining;
    fsm.requestStorage = () => calls.push('requestStorage');
    fsm.startLoop = () => calls.push('startMining');
    taskManager.isTaskLoopRunning = () => taskRunning;
    taskManager.stopTaskLoop = () => { taskRunning = false; calls.push('stopTask'); };
    taskManager.startTaskLoop = () => { taskRunning = true; calls.push('startTask'); };
    store.storeAtBase = async () => { calls.push('store'); return true; };
    const restore = () => {
        fsm.state.isLoopRunning = saved.running;
        fsm.requestStorage = saved.requestStorage;
        fsm.startLoop = saved.startLoop;
        taskManager.isTaskLoopRunning = saved.isTaskLoopRunning;
        taskManager.startTaskLoop = saved.startTaskLoop;
        taskManager.stopTaskLoop = saved.stopTaskLoop;
        store.storeAtBase = saved.storeAtBase;
    };
    const chats = [];
    const bot = { entity: {}, chat: (text) => chats.push(text) };
    return { calls, chats, bot, restore };
}

test('storage：任務模式中先停任務、回基地存倉，存完繼續任務，不會開始挖土', async () => {
    const { calls, bot, restore } = stubs({ task: true });
    try {
        await storeNow(bot);
        assert.deepStrictEqual(calls, ['stopTask', 'store', 'startTask']);
    } finally {
        restore();
    }
});

test('storage：挖土中照舊插隊存倉；什麼都沒在做就存完待命', async () => {
    const mining = stubs({ mining: true });
    try {
        await storeNow(mining.bot);
        assert.deepStrictEqual(mining.calls, ['requestStorage']);
    } finally {
        mining.restore();
    }
    const idle = stubs();
    try {
        await storeNow(idle.bot);
        assert.deepStrictEqual(idle.calls, ['store']);
        assert.ok(idle.chats.some((text) => text.includes('待命')));
    } finally {
        idle.restore();
    }
});

const { EventEmitter } = require('node:events');
const { payMaster, PAY_CONFIG } = require('./masterCommands');

function payBot(serverReply) {
    const bot = new EventEmitter();
    bot.chats = [];
    bot.chat = (text) => {
        bot.chats.push(text);
        if (text.startsWith('/pay') && serverReply) setTimeout(() => bot.emit('messagestr', serverReply, 'system'), 5);
    };
    return bot;
}

test('payme：數字不對回用法，不送 /pay', async () => {
    for (const bad of ['', '0', '-5', '1.5', '1,000', 'abc']) {
        const bot = payBot();
        assert.strictEqual(await payMaster(bot, bad), null);
        assert.ok(bot.chats.every((text) => !text.startsWith('/pay')), bad);
        assert.match(bot.chats[0], /用法：payme 數字/);
    }
});

test('payme：送 /pay 主人 數字；伺服器回錯誤就印出並私訊主人失敗原因', async () => {
    const saved = PAY_CONFIG.watchMs;
    PAY_CONFIG.watchMs = 30;
    try {
        const failBot = payBot('[系統] 你的餘額不足');
        const failed = await payMaster(failBot, '500');
        assert.strictEqual(failBot.chats[0], '/pay HIRO_QQX 500');
        assert.strictEqual(failed.ok, false);
        assert.match(failBot.chats[1], /轉帳 500 失敗：\[系統\] 你的餘額不足/);

        const quietBot = payBot();
        assert.strictEqual((await payMaster(quietBot, '7')).ok, false); // 沒回覆也讀不到餘額：當作失敗

        const okBot = payBot('[系統] 已轉帳 7 給 HIRO_QQX');
        assert.strictEqual((await payMaster(okBot, '7')).ok, null); // 讀不到餘額，只能說看不出成功沒
    } finally {
        PAY_CONFIG.watchMs = saved;
    }
});

const { handleChatMessage } = require('./masterCommands');
const { notifyMaster, setMasterNotify, isMasterNotifyEnabled } = require('../core/utils');

test('notify：預設關閉，主動私訊不送；私訊 notify 切換，回覆指令不受開關影響', () => {
    const chats = [];
    const bot = { entity: {}, chat: (text) => chats.push(text) };
    const pm = (text) => handleChatMessage(bot, `[HIRO_QQX -> 你] ${text}`, 'system');
    setMasterNotify(false); // 測試共用同一個程式，先回到預設的關閉
    notifyMaster(bot, '提醒');
    assert.deepStrictEqual(chats, []);

    pm('notify');
    assert.strictEqual(isMasterNotifyEnabled(), true);
    assert.match(chats.pop(), /已開啟主動私訊/);
    notifyMaster(bot, '提醒');
    assert.strictEqual(chats.pop(), '/m HIRO_QQX 提醒');

    pm('notify off');
    assert.strictEqual(isMasterNotifyEnabled(), false);
    assert.match(chats.pop(), /已關閉主動私訊/); // 關閉的回覆照樣送
    setMasterNotify(false);
});

test('控制台指令跟私訊走同一套：notify on 一樣切換並回覆主人', () => {
    const { runPanelCommand } = require('./masterCommands');
    const chats = [];
    const bot = { entity: {}, chat: (text) => chats.push(text) };
    setMasterNotify(false);
    runPanelCommand(bot, '  notify on ');
    assert.strictEqual(isMasterNotifyEnabled(), true);
    assert.match(chats.pop(), /^\/m HIRO_QQX .*已開啟主動私訊/);
    runPanelCommand(bot, '');           // 空的不做事
    assert.strictEqual(chats.length, 0);
    setMasterNotify(false);
});

// ---------- 全部蓋結束後：回基地，等一下自動開始任務模式 ----------

function withAfterBuild(fn) {
    return async () => {
        const config = require('../../config');
        const saved = config.BUILD.AFTER_BUILD;
        config.BUILD.AFTER_BUILD = { warpBase: true, taskDelayMs: 30 };
        const s = stubs();
        try {
            await fn(s, config);
        } finally {
            config.BUILD.AFTER_BUILD = saved;
            s.restore();
        }
    };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('全部蓋結束：回基地，等一下自動開始任務模式', withAfterBuild(async ({ calls, chats, bot }, config) => {
    const { afterBuildEnded } = require('./masterCommands');
    afterBuildEnded(bot, 'build');
    assert.strictEqual(chats[0], config.WARP_BASE_COMMAND);
    assert.ok(chats.some((t) => t.includes('秒後自動開始任務模式')));
    assert.deepStrictEqual(calls, []); // 還在待機
    await wait(80);
    assert.deepStrictEqual(calls, ['startTask']);
}));

test('全部蓋結束：測試（bp test）結束不回基地；待機中主人下指令就取消，查詢類指令不取消', withAfterBuild(async ({ calls, chats, bot }) => {
    const { afterBuildEnded, handleChatMessage } = require('./masterCommands');
    afterBuildEnded(bot, 'test');
    assert.deepStrictEqual(chats, []);

    const pm = (text) => handleChatMessage(bot, `[HIRO_QQX -> 你] ${text}`, 'system');
    afterBuildEnded(bot, 'build');
    pm('board');      // 查詢：不取消
    pm('bp status');  // 查詢：不取消
    await wait(80);
    assert.deepStrictEqual(calls, ['startTask']);

    calls.length = 0;
    taskManager.stopTaskLoop();
    calls.length = 0;
    afterBuildEnded(bot, 'build');
    pm('stop');       // 主人要它停：取消
    await wait(80);
    assert.ok(!calls.includes('startTask'));
}));

test('全部蓋結束：建築模式自己結束才通知；bp stop 停下的不通知', async () => {
    const buildMode = require('../build/buildMode');
    const events = [];
    buildMode.onJobEnded((e) => events.push(e.kind));
    buildMode.useBlueprint({ file: 't', dimension: 'the_end', placement: { origin: [0, 0, 0] }, counts: {}, blocks: new Map() });
    const bot = { entity: { position: { x: 0, y: 0, z: 0 } }, on() { }, removeListener() { }, chat() { } };
    const config = require('../../config');
    const savedAfter = config.BUILD.AFTER_BUILD;
    config.BUILD.AFTER_BUILD = null; // 這裡只測通知，不排「自動開始任務模式」
    try {
        buildMode.startBuild(bot, { all: true }, () => { }); // 藍圖裡沒有會放的方塊 → 自己結束
        await wait(20);
        assert.deepStrictEqual(events, ['build']);

        buildMode.useBlueprint(null);
        const savedDir = config.BUILD.LITEMATICA_CONFIG_DIR;
        config.BUILD.LITEMATICA_CONFIG_DIR = __dirname; // 讀藍圖要等一下也沒關係：馬上 stop
        buildMode.startBuild(bot, { all: true }, () => { });
        buildMode.stopBuild();
        await wait(20);
        config.BUILD.LITEMATICA_CONFIG_DIR = savedDir;
        assert.deepStrictEqual(events, ['build']); // stop 的那次沒通知
    } finally {
        buildMode.useBlueprint(null);
        config.BUILD.AFTER_BUILD = savedAfter;
    }
});

test('BOT 就是主人帳號：自己私訊自己的訊息不當指令，回覆也不私訊（以前會無限循環）', () => {
    const { handleChatMessage, replyMaster } = require('./masterCommands');
    const sent = [];
    const self = { username: 'HIRO_QQX', chat: (text) => sent.push(text) };
    handleChatMessage(self, '[HIRO_QQX -> 你] board', 'system');
    handleChatMessage(self, '[HIRO_QQX -> 你] 可用指令：go、stop', 'system');
    replyMaster(self, '收到');
    assert.deepStrictEqual(sent, []);

    const bot = { username: 'HIRO_NAGA', chat: (text) => sent.push(text) };
    replyMaster(bot, '收到');
    assert.deepStrictEqual(sent, ['/m HIRO_QQX 收到']); // 一般 BOT 照舊私訊主人
});

test('觀察者模式中下會換工作的指令：先停建築、切回來，才執行；切不回來就不執行；查詢指令照常', async () => {
    const spectator = require('../build/spectator');
    const buildMode = require('../build/buildMode');
    const { handleChatMessage } = require('./masterCommands');
    const original = { isSpectator: spectator.isSpectator, leaveBeforeSwitch: spectator.leaveBeforeSwitch, stopBuild: buildMode.stopBuild };
    const order = [];
    const sent = [];
    const bot = { username: 'HIRO_NAGA', entity: {}, chat: (text) => sent.push(text) };
    let inSpectator = true;
    let canLeave = true;
    spectator.isSpectator = () => inSpectator;
    buildMode.stopBuild = () => order.push('stopBuild');
    spectator.leaveBeforeSwitch = async () => {
        order.push('leave');
        if (canLeave) inSpectator = false;
        return canLeave ? { ok: true } : { ok: false, reason: '上方都塞不下身體' };
    };
    try {
        handleChatMessage(bot, '[HIRO_QQX -> 你] stop', 'system');
        assert.deepStrictEqual(sent, []); // 還沒切回來前什麼都不做
        await new Promise((r) => setTimeout(r, 10));
        assert.deepStrictEqual(order.slice(0, 2), ['stopBuild', 'leave']); // 之後 stop 本身又停一次建築，沒關係
        assert.match(sent[0], /已停止工作/);

        inSpectator = true;
        canLeave = false;
        sent.length = 0;
        handleChatMessage(bot, '[HIRO_QQX -> 你] wp HIRO_QQX_2', 'system');
        await new Promise((r) => setTimeout(r, 10));
        assert.ok(!sent.some((t) => t.startsWith('/warp')), '切不回來就不傳送');
        assert.match(sent[0], /切不回來（上方都塞不下身體），先不執行 wp HIRO_QQX_2/);

        sent.length = 0;
        order.length = 0;
        handleChatMessage(bot, '[HIRO_QQX -> 你] notify on', 'system');
        assert.deepStrictEqual(order, []); // 查詢、設定類不用切回來
        assert.match(sent[0], /已開啟主動私訊/);
    } finally {
        Object.assign(spectator, { isSpectator: original.isSpectator, leaveBeforeSwitch: original.leaveBeforeSwitch });
        buildMode.stopBuild = original.stopBuild;
        require('../core/utils').setMasterNotify(false);
    }
});

test('isPassiveCommand：bp check、bp wrong 會取消「建築結束後自動開始任務」；bp status、bp ts 不會', () => {
    const { isPassiveCommand } = require('./masterCommands');
    assert.strictEqual(isPassiveCommand({ command: 'bp', args: 'check' }), false);
    assert.strictEqual(isPassiveCommand({ command: 'bp', args: 'wrong' }), false);
    assert.strictEqual(isPassiveCommand({ command: 'bp', args: 'status' }), true);
    assert.strictEqual(isPassiveCommand({ command: 'bp', args: 'ts here' }), true);
    assert.strictEqual(isPassiveCommand({ command: 'here' }), true);
});
