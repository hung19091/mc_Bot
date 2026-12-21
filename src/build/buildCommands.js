// 私訊 bp 指令：
//   bp load [關鍵字]  重新讀 Litematica 投影（沒關鍵字就用開著的那個），回報原點、範圍、方塊數
//   bp check          只看不動：現場跟藍圖比對（吻合度、音階盒各種狀況）
//   bp test [方塊] [個數] [懸空]  測試模式：只做一種方塊（沒寫是音階盒），做完個數（預設 config.BUILD.TEST_COUNT）就停；
//                                 加「懸空」只做底下還沒蓋的。例：bp test、bp test 沙子 1、bp test 5 懸空
//   bp build [方塊]   全部蓋：一輪一輪拿材料、蓋到藍圖裡這種方塊全部完成（目前只支援音階盒）。bp 音階盒 也可以
//   bp status         目前進度
//   bp stop           停止建築模式（stop 也會停）
const config = require('../../config');
const buildMode = require('./buildMode');
const { describeBlueprint } = require('./blueprint');
const { errorMessage } = require('../core/utils');
const { resolveBlockName, supportedText, displayName, NOTE_BLOCK } = require('./blockNames');

const USAGE = 'bp 指令：bp load [關鍵字]（讀 Litematica 投影）、bp check（比對現場，不動手）、bp test [方塊] [個數] [懸空]（只做一種方塊，沒寫是音階盒，例：bp test 沙子 1）、'
    + 'bp build 音階盒（全部蓋，也可以打 bp 音階盒）、bp status（進度）、bp stop';
// 全部蓋目前支援的方塊（普通方塊主人自己蓋，BOT 專攻要調音的音階盒）
const BUILD_BLOCKS = new Set([NOTE_BLOCK]);
const MAX_TEST_COUNT = 64;

/** 長訊息切成幾段私訊（伺服器一則訊息有長度上限）。 */
function splitMessage(text, size = 180) {
    const parts = [];
    for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
    return parts;
}

const FLOATING_WORDS = ['懸空', 'air', 'float'];

/**
 * bp test 後面的參數，順序不拘：數字是個數、「懸空」只做底下還沒蓋的、其他字是方塊名稱。
 * @returns {{block: string, count: number, onlyFloating: boolean, error?: string}}
 */
function parseTestArgs(words) {
    let block = null;
    let count = null;
    let onlyFloating = false;
    for (const word of words.filter(Boolean)) {
        if (/^\d+$/.test(word)) {
            if (count !== null) return { error: `個數寫了兩次：${word}。用法：bp test [方塊] [個數] [懸空]` };
            count = Number(word);
        } else if (FLOATING_WORDS.includes(word.toLowerCase())) {
            onlyFloating = true;
        } else {
            const id = resolveBlockName(word);
            if (!id) return { error: `不認得「${word}」。目前可以測：${supportedText()}` };
            if (block !== null) return { error: '一次只能測一種方塊。' };
            block = id;
        }
    }
    if (count === null) count = config.BUILD.TEST_COUNT;
    if (count < 1 || count > MAX_TEST_COUNT) return { error: `個數要是 1~${MAX_TEST_COUNT}，例如 bp test 沙子 1。` };
    return { block: block || NOTE_BLOCK, count, onlyFloating };
}

/** 開始全部蓋 block（解析不到的名稱、還不支援的方塊回覆主人）。 */
function startFullBuild(bot, block, typed, { reply, stopOtherModes }) {
    if (!block) {
        reply(`不認得「${typed}」。全部蓋目前只支援音階盒。`);
        return;
    }
    if (!BUILD_BLOCKS.has(block)) {
        reply(`全部蓋目前只支援音階盒（${displayName(block)}可以用 bp test ${displayName(block)} 個數 測試）。`);
        return;
    }
    if (buildMode.isBuildRunning()) {
        reply('建築模式已經在跑了，先 bp stop。');
        return;
    }
    stopOtherModes();
    buildMode.startBuild(bot, { block }, reply);
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {string} args bp 後面的文字
 * @param {{reply: (text: string) => void, stopOtherModes: () => void}} hooks
 *   stopOtherModes：開工前停掉挖土、任務等其他模式（由 commands 提供，建築模式本身不認識它們）
 */
async function handleBuildCommand(bot, args, { reply, stopOtherModes }) {
    const [sub = '', ...rest] = args.trim().split(/\s+/);
    const say = (text) => splitMessage(text).forEach(reply);
    try {
        switch (sub.toLowerCase()) {
            case 'load': {
                const bp = await buildMode.reloadBlueprint(rest.join(' '));
                say(`📐 ${describeBlueprint(bp)}`);
                return;
            }
            case 'check': {
                const bp = buildMode.getBlueprint() || await buildMode.reloadBlueprint();
                if (!buildMode.isAtSite(bot, bp)) {
                    say(`我在 ${bot.game.dimension}，離藍圖 ${Math.round(buildMode.distanceToSite(bot, bp))} 格（藍圖在 ${bp.dimension}），看不到現場。`);
                    return;
                }
                const report = buildMode.inspect(bot, bp);
                console.log(`🔍 [建築] bp check：${buildMode.describeInspect(report)}`);
                say(`🔍 ${buildMode.describeInspect(report)}`);
                return;
            }
            case 'test': {
                const parsed = parseTestArgs(rest);
                if (parsed.error) {
                    reply(parsed.error);
                    return;
                }
                if (buildMode.isBuildRunning()) {
                    reply('建築模式已經在跑了，先 bp stop。');
                    return;
                }
                stopOtherModes();
                buildMode.startTest(bot, parsed, reply);
                return;
            }
            case 'build': {
                const block = rest.length > 0 ? resolveBlockName(rest.join('')) : NOTE_BLOCK;
                startFullBuild(bot, block, rest.join(' '), { reply, stopOtherModes });
                return;
            }
            case 'status': {
                const progress = buildMode.getProgress();
                reply(buildMode.isBuildRunning() ? `🏗️ 建築模式進行中：${progress}` : `建築模式沒在跑。${progress ? `上次：${progress}` : ''}`);
                return;
            }
            case 'stop':
                buildMode.stopBuild();
                reply('收到，已停止建築模式。');
                return;
            default: {
                // bp 音階盒：直接當成全部蓋
                const block = sub ? resolveBlockName(sub) : null;
                if (block && rest.length === 0) {
                    startFullBuild(bot, block, sub, { reply, stopOtherModes });
                    return;
                }
                reply(USAGE);
            }
        }
    } catch (err) {
        console.error('❌ [建築] bp 指令失敗：', err);
        say(`❌ ${errorMessage(err)}`);
    }
}

module.exports = { handleBuildCommand, parseTestArgs, splitMessage, USAGE };
