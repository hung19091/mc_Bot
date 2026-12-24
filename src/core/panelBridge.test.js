const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { collectStatus, collectInventory, handlePanelMessage, installPanelBridge, reportMsaCode } = require('./panelBridge');

const extra = { mode: 'task', notify: false, username: 'HIRO_NAGA' };

test('collectStatus：離線只回基本資料；在線帶位置、血量、背包空格、手上', () => {
    assert.deepStrictEqual(
        { ...collectStatus(null, extra), at: 0 },
        { online: false, username: 'HIRO_NAGA', mode: 'task', notify: false, at: 0 }
    );
    const bot = {
        entity: { position: new Vec3(10.26, 64, -3.91) },
        game: { dimension: 'minecraft:overworld' },
        health: 19.5, food: 18,
        inventory: { emptySlotCount: () => 7 },
        heldItem: { name: 'diamond_pickaxe', count: 1 },
        player: { ping: 42 },
        scoreboard: {}
    };
    const status = collectStatus(bot, extra);
    assert.strictEqual(status.online, true);
    assert.deepStrictEqual(status.position, { x: 10.3, y: 64, z: -3.9 });
    assert.strictEqual(status.dimension, 'overworld');
    assert.strictEqual(status.emptySlots, 7);
    assert.strictEqual(status.held, 'diamond_pickaxe×1');
    assert.strictEqual(status.task, null); // 沒有側邊欄
});

test('handlePanelMessage：/ 開頭直接送遊戲指令，其他交給指令流程；BOT 不在線就不送', () => {
    const chats = [];
    const commands = [];
    const bot = { entity: {}, chat: (text) => chats.push(text) };
    const hooks = { getBot: () => bot, runCommand: (_, text) => commands.push(text) };
    handlePanelMessage({ type: 'command', text: ' /warp HIRO_QQX_2 ' }, hooks);
    handlePanelMessage({ type: 'command', text: 'go' }, hooks);
    handlePanelMessage({ type: 'other', text: 'stop' }, hooks);
    assert.deepStrictEqual(chats, ['/warp HIRO_QQX_2']);
    assert.deepStrictEqual(commands, ['go']);

    handlePanelMessage({ type: 'command', text: 'go' }, { getBot: () => null, runCommand: () => assert.fail('不該執行') });
});

test('installPanelBridge：沒有 IPC 就不裝；有的話一裝好就回報狀態，收到指令後再回報', () => {
    assert.strictEqual(installPanelBridge({}, {}), false);
    const proc = new EventEmitter();
    const sent = [];
    proc.connected = true;
    proc.send = (message) => sent.push(message);
    const commands = [];
    const bot = { entity: { position: new Vec3(0, 64, 0) }, chat() {} };
    const installed = installPanelBridge({
        getBot: () => bot, getMode: () => 'idle', isNotifyOn: () => true, username: 'HIRO_NAGA',
        runCommand: (_, text) => commands.push(text)
    }, proc);
    assert.strictEqual(installed, true);
    assert.strictEqual(sent[0].type, 'status');
    assert.strictEqual(sent[0].status.notify, true);
    proc.emit('message', { type: 'command', text: 'storage' });
    assert.deepStrictEqual(commands, ['storage']);
    assert.strictEqual(sent.length, 2);
});

test('reportMsaCode：有控制台就把網址和代碼送過去', () => {
    const sent = [];
    reportMsaCode({ verification_uri: 'https://microsoft.com/link', user_code: 'ABCD1234' }, { connected: true, send: (m) => sent.push(m) });
    assert.deepStrictEqual(sent, [{ type: 'msa', uri: 'https://microsoft.com/link', code: 'ABCD1234' }]);
});

test('collectInventory：46 格照背包視窗編號，帶耐久、附魔、選中的快捷欄', () => {
    const slots = [];
    slots[9] = { name: 'cobblestone', count: 64 };
    slots[36] = { name: 'diamond_pickaxe', count: 1, maxDurability: 1561, durabilityUsed: 390, enchants: [{ name: 'efficiency', lvl: 5 }] };
    slots[45] = { name: 'shield', count: 1, maxDurability: 336, durabilityUsed: 0, get enchants() { throw new Error('不支援'); } };
    const inv = collectInventory({ inventory: { slots }, quickBarSlot: 0 });
    assert.strictEqual(inv.slots.length, 46);
    assert.strictEqual(inv.selected, 0);
    assert.deepStrictEqual(inv.slots[9], { name: 'cobblestone', count: 64 });
    assert.deepStrictEqual(inv.slots[36], { name: 'diamond_pickaxe', count: 1, dur: 0.75, ench: true });
    assert.deepStrictEqual(inv.slots[45], { name: 'shield', count: 1, dur: 1 });
    assert.strictEqual(inv.slots[10], null);
});

test('handlePanelMessage：背包動作交給 inventoryAction，BOT 不在線就不做', async () => {
    const seen = [];
    const inventoryAction = async (bot, request) => { seen.push(request); return { ok: true }; };
    const bot = { entity: {} };
    await handlePanelMessage({ type: 'inventory', action: 'toss', slot: 9, name: 'dirt' }, { getBot: () => bot, runCommand() { }, inventoryAction });
    handlePanelMessage({ type: 'inventory', action: 'toss', slot: 9 }, { getBot: () => null, runCommand() { }, inventoryAction });
    assert.deepStrictEqual(seen, [{ action: 'toss', slot: 9, name: 'dirt' }]);
});
