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
