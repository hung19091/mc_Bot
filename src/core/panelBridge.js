// 控制台橋接：BOT 由控制台（tools/panel/serve.mjs）啟動時，透過 IPC 每秒回報狀態、接收按鈕和輸入框送來的指令。
// 直接執行 node index.js（小黑窗模式）時沒有 IPC（process.send 不存在），這裡什麼都不做。
const { readTask } = require('../task/shared');
const { runInventoryAction } = require('./inventoryActions');

// 會把 BOT 傳走的遊戲指令
const TELEPORT_COMMAND = /^\/(warp|homes?|back|rtp|spawn|tpa|tpahere|tpaccept|ts)\b/i;

const PANEL_CONFIG = {
    statusIntervalMs: 1000
};

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * 背包快照（控制台背包畫面用）：slots 照遊戲的背包視窗編號，5~8 盔甲、9~35 背包、36~44 快捷欄、45 副手。
 * 每格 null 或 { name, count, dur（剩幾成耐久，0~1，沒耐久的不給）, ench（有附魔） }。
 * @param {import('mineflayer').Bot} bot
 */
function collectInventory(bot) {
    const slots = bot.inventory && Array.isArray(bot.inventory.slots) ? bot.inventory.slots : [];
    return {
        selected: typeof bot.quickBarSlot === 'number' ? bot.quickBarSlot : null,
        slots: Array.from({ length: 46 }, (_, index) => {
            const item = slots[index];
            if (!item) return null;
            const entry = { name: item.name, count: item.count };
            if (bot.registry && bot.registry.foodsByName && bot.registry.foodsByName[item.name]) entry.food = true; // 右鍵選單有「吃」
            if (item.maxDurability) entry.dur = Math.max(0, Math.round((1 - (item.durabilityUsed || 0) / item.maxDurability) * 100) / 100);
            try {
                if (Array.isArray(item.enchants) && item.enchants.length > 0) entry.ench = true;
            } catch {
                // 有些版本讀附魔會丟錯，當作沒附魔
            }
            return entry;
        })
    };
}

/**
 * 給控制台顯示的狀態（純資料，可以直接 JSON 化）。
 * @param {import('mineflayer').Bot|null} bot
 * @param {{mode: string, notify: boolean, username: string}} extra
 */
function collectStatus(bot, { mode, notify, username }) {
    const online = Boolean(bot && bot.entity);
    const status = { online, username, mode, notify, at: Date.now() };
    if (!online) return status;

    const { x, y, z } = bot.entity.position;
    status.position = { x: round1(x), y: round1(y), z: round1(z) };
    status.dimension = bot.game && bot.game.dimension ? String(bot.game.dimension).replace(/^minecraft:/, '') : null;
    status.health = typeof bot.health === 'number' ? round1(bot.health) : null;
    status.food = typeof bot.food === 'number' ? bot.food : null;
    status.emptySlots = bot.inventory && typeof bot.inventory.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : null;
    status.held = bot.heldItem ? `${bot.heldItem.name}×${bot.heldItem.count}` : null;
    status.ping = bot.player && typeof bot.player.ping === 'number' ? bot.player.ping : null;
    try {
        status.inventory = collectInventory(bot);
    } catch {
        status.inventory = null; // 背包讀不到不影響其他狀態
    }

    let info = null;
    try {
        info = readTask(bot);
    } catch {
        info = null; // 側邊欄讀不到就不顯示任務
    }
    status.emeralds = info ? info.emeralds : null;
    status.task = info && info.taskName ? {
        name: info.taskName,
        target: info.targetName || info.target || '',
        progress: info.progress,
        total: info.total,
        status: info.status,
        cooldownMs: info.cooldownMs
    } : null;
    return status;
}

/**
 * 處理控制台送來的一則訊息。指令跟私訊一樣交給 runCommand；/ 開頭的直接當遊戲指令送出。
 * @param {{type: string, text?: string}} message
 * @param {{getBot: () => any, runCommand: (bot: any, text: string) => void}} hooks
 */
function handlePanelMessage(message, { getBot, runCommand, inventoryAction = runInventoryAction }) {
    if (message && message.type === 'inventory') {
        // 背包畫面的右鍵選單：丟掉、拿到手上、穿上…
        const bot = getBot();
        if (!bot || !bot.entity) {
            console.log('⚠️ [控制台] BOT 還沒上線，背包動作沒做');
            return;
        }
        console.log(`🖥️ [控制台] 背包動作：${message.action} 第 ${message.slot} 格（${message.name || '?'}）`);
        return inventoryAction(bot, { action: message.action, slot: message.slot, name: message.name });
    }
    if (!message || message.type !== 'command') return;
    const text = String(message.text || '').trim();
    if (!text) return;
    const bot = getBot();
    if (!bot || !bot.entity) {
        console.log(`⚠️ [控制台] BOT 還沒上線，指令沒送出：${text}`);
        return;
    }
    if (text.startsWith('/')) {
        // 傳送類指令在觀察者模式要先切回來（在牆裡切回來會窒息）；/cgm 本身照送
        const spectator = require('../build/spectator');
        if (TELEPORT_COMMAND.test(text) && spectator.isSpectator(bot)) {
            return spectator.leaveBeforeSwitch(bot, `控制台送了 ${text}`).then((left) => {
                if (!left.ok) {
                    console.log(`❌ [控制台] 還在觀察者模式、切不回來，先不送 ${text}`);
                    return;
                }
                console.log(`🖥️ [控制台] 送出遊戲指令：${text}`);
                bot.chat(text);
            });
        }
        console.log(`🖥️ [控制台] 送出遊戲指令：${text}`);
        bot.chat(text);
        return;
    }
    runCommand(bot, text);
}

/**
 * 由控制台啟動時才裝：定時回報狀態、接收指令；控制台關掉（IPC 斷了）BOT 程式跟著結束。
 * @param {{getBot: () => any, getMode: () => string, isNotifyOn: () => boolean, username: string,
 *          runCommand: (bot: any, text: string) => void}} hooks
 * @returns {boolean} 是否有裝（有控制台）
 */
function installPanelBridge(hooks, proc = process) {
    if (typeof proc.send !== 'function') return false;
    const send = (message) => {
        try {
            if (proc.connected) proc.send(message);
        } catch {
            // 控制台剛好關掉，不影響 BOT
        }
    };
    const report = () => send({
        type: 'status',
        status: collectStatus(hooks.getBot(), { mode: hooks.getMode(), notify: hooks.isNotifyOn(), username: hooks.username })
    });
    const timer = setInterval(report, PANEL_CONFIG.statusIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    proc.on('message', (message) => {
        let pending;
        try {
            pending = handlePanelMessage(message, hooks);
        } catch (err) {
            console.error('❌ [控制台] 指令執行失敗：', err);
        }
        report();
        // 背包動作做完再回報一次，網頁馬上看到背包變了
        if (pending && typeof pending.then === 'function') {
            pending.catch((err) => console.error('❌ [控制台] 背包動作失敗：', err)).finally(report);
        }
    });
    proc.on('disconnect', () => {
        console.log('🖥️ [控制台] 控制台已關閉，BOT 跟著下線。');
        process.exit(0);
    });
    report();
    return true;
}

/** 微軟登入代碼：印在小黑窗（備用），有控制台的話也送過去顯示。 */
function reportMsaCode(data, proc = process) {
    const uri = data && (data.verification_uri || data.verificationUri);
    const code = data && (data.user_code || data.userCode);
    console.log(`🔑 [登入] 請到 ${uri} 輸入代碼 ${code} 完成微軟登入`);
    if (typeof proc.send === 'function' && proc.connected) proc.send({ type: 'msa', uri, code });
}

module.exports = { installPanelBridge, collectStatus, collectInventory, handlePanelMessage, reportMsaCode, PANEL_CONFIG };
