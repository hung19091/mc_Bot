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
