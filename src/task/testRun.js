// 試跑任務：主人私訊「test 關鍵字 [秒數]」，照 tasks.js 那條規則的步驟實際跑一次，
// 時間到就停下、歸還借來的東西、回家，並私訊結果。不用等側邊欄真的出現那個任務。
// 不會接任務、不會等抽獎、不管 storeAfter；跑的期間挖土與任務模式要先關掉（由 masterCommands 負責）。
const config = require('../../config');
const { haltBot, errorMessage } = require('../core/utils');
const { TASK_CONFIG, pause } = require('./shared');
const { runSteps, stopWorkers } = require('./steps');
const { returnToChests } = require('./borrow');
const { NEED_TOOL_EVENT } = require('./harvest');

const TEST_CONFIG = {
    defaultSeconds: 60,
    maxSeconds: 30 * 60
};

let generation = 0;
let running = false;

const removeSpaces = (text) => String(text).replace(/\s+/g, '');

/**
 * 用關鍵字找要試跑的規則：規則的 match 包含關鍵字（例如「甜莓」），
 * 或關鍵字包含規則的全部 match（例如貼上整段「成熟收穫 甜莓」）。只找有 steps 的規則，照 tasks.js 的順序。
 * @returns {object[]} 符合的規則
 */
function findTestRules(rules, keyword) {
    const key = removeSpaces(keyword);
    if (!key) return [];
    return rules.filter((rule) => {
        if (!Array.isArray(rule.steps)) return false;
        const matches = [].concat(rule.match).map(removeSpaces);
        return matches.join('').includes(key) || matches.every((text) => key.includes(text));
    });
}

/** 秒數：沒寫用預設，太長就截到上限。 */
function resolveSeconds(text) {
    const seconds = Number(text);
    if (!text || !Number.isFinite(seconds) || seconds <= 0) return TEST_CONFIG.defaultSeconds;
    return Math.min(Math.round(seconds), TEST_CONFIG.maxSeconds);
}

function isTestRunning() {
    return running;
}

/** 中途喊停（stop、go、task 指令）：步驟與背景工作都會停，但不會歸還、不回家。 */
function stopTaskTest() {
    if (!running) return;
    running = false;
    generation += 1;
    stopWorkers();
    console.log('🛑 [試跑] 已中止。');
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {object} rule tasks.js 的一條規則
 * @param {number} seconds 跑多久
 * @param {(text: string) => void} reply 私訊主人
 */
async function runTaskTest(bot, rule, seconds, reply) {
    stopTaskTest();
    const myGeneration = ++generation;
    running = true;
    const alive = () => running && generation === myGeneration; // 沒被喊停
    const deadline = Date.now() + seconds * 1000;
    let needTool = null; // dig 回報工具壞了：試跑提早結束，回報失敗（不自動補給）
    const isActive = () => alive() && Date.now() < deadline && !needTool; // 試跑時間內
    const onNeedTool = ({ block }) => { needTool = block; };
    bot.on(NEED_TOOL_EVENT, onNeedTool);
    const label = [].concat(rule.match).join(' + ');
    const borrowed = [];
    let failure = null;

    console.log(`🧪 [試跑] 開始：${label}，${seconds} 秒後結束`);
    try {
        await runSteps(bot, rule.steps, isActive, borrowed, { test: true });
        // 步驟都送出了，背景工作（採收、釣魚…）繼續跑到時間到
        if (isActive()) console.log('🧪 [試跑] 步驟都執行完了，背景工作繼續跑到時間結束');
        await pause(Math.max(0, deadline - Date.now()), isActive);
    } catch (err) {
        failure = errorMessage(err);
        console.log(`❌ [試跑] 步驟失敗：${failure}`);
    } finally {
        bot.removeListener(NEED_TOOL_EVENT, onNeedTool);
    }
    if (!failure && needTool) failure = `身上沒有挖得動 ${needTool} 的工具（任務模式會回基地補鎬子再重來）`;

    stopWorkers();
    haltBot(bot);
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    if (!alive()) return; // 被喊停：其他指令接手

    const problems = borrowed.length > 0 ? await returnToChests(bot, borrowed, alive) : [];
    if (!alive()) return;

    console.log(`🏠 [試跑] 結束，回家：${config.TASK_HOME_COMMAND}`);
    bot.chat(config.TASK_HOME_COMMAND);
    await pause(TASK_CONFIG.homeWaitMs, alive);
    if (generation === myGeneration) running = false;

    const returned = problems.length > 0 ? `；借來的東西沒放回去：${problems.join('；')}` : '';
    reply(failure
        ? `🧪 試跑「${label}」失敗：${failure}${returned}。已回家。`
        : `🧪 試跑「${label}」${seconds} 秒跑完沒出錯${returned}，已回家。細節看小黑窗。`);
}

module.exports = { runTaskTest, stopTaskTest, isTestRunning, findTestRules, resolveSeconds, TEST_CONFIG };
