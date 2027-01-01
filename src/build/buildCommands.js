// 私訊 bp 指令：
//   bp load [關鍵字]  重新讀 Litematica 投影（沒關鍵字就用開著的那個），回報原點、範圍、方塊數
//   bp check          只看不動（不在工地就先照 SITE_COMMANDS 傳送過去）：現場跟藍圖比對（吻合度、每種方塊還缺幾個＝還沒蓋＋蓋錯要換的，方便補貨；音階盒狀況印在小黑窗）
//   bp wrong          蓋錯的格子（藍圖要 A、現場是別的方塊）：私訊最近的 10 格座標，全部印在小黑窗。BOT 不拆
//                     （check、wrong 遇到藍圖太大有格子沒載入，會飛過去載入、記下現場再一起比對，見 loadSite.js）
//   bp test [方塊] [個數] [懸空]  測試模式：只做一種方塊（沒寫是音階盒），做完個數（預設 config.BUILD.TEST_COUNT）就停；
//                                 加「懸空」只做底下還沒蓋的。例：bp test、bp test 沙子 1、bp test 5 懸空
//   bp build [方塊…]  全部蓋：一輪一輪拿材料、蓋到藍圖裡這些方塊全部完成。
//                     沒寫方塊、或寫「全部」：藍圖裡 BOT 會放的全部；缺貨的材料先跳過、蓋其他的。
//                     例：bp build、bp 全部、bp build 音階盒、bp 音階盒、bp build 石頭 玻璃
//   bp status         目前進度
//   bp ts [分流]      工地在第幾分流（bp 分流 也可以）：bp ts 37 設定、bp ts 這裡（或 bp ts here）用 BOT 現在的分流、bp ts 清除 改回照 SITE_COMMANDS、
//                     bp ts 看目前設定。存在 build-site.json，馬上生效、重開 BOT 還記得
//   bp air [on|off]   空中建築模式（bp 空中 也可以）：開著時放完不落地，除非腳下 4 格內（手搆得到的距離）就有地板；浮著直接飛去下一格
//                     （懸空的建築只能這樣蓋，比較耗飛行時間）。每一輪做完、去材料站、停下時照樣落地。沒寫 on/off 看目前設定，重開 BOT 還記得
//   bp stop           停止建築模式（stop 也會停）
const config = require('../../config');
const buildMode = require('./buildMode');
const { describeBlueprint } = require('./blueprint');
const { reportWrongBlocks, surveyShortage, describeShortage, staleHint } = require('./wrongBlocks');
const { surveyAlignment } = require('./survey');
const { errorMessage } = require('../core/utils');
const { loadWholeSite } = require('./loadSite');
const { resolveBlockName, supportedText, NOTE_BLOCK, isAllWord } = require('./blockNames');
const siteShard = require('./siteShard');
const shard = require('../core/shard');

const USAGE = 'bp 指令：bp load [關鍵字]（讀 Litematica 投影）、bp check（比對現場、列出還缺的材料，不動手）、bp wrong（蓋錯的座標）、bp test [方塊] [個數] [懸空]（只做一種方塊，沒寫是音階盒，例：bp test 沙子 1）、'
    + 'bp build [方塊…]（全部蓋；沒寫或寫「全部」是 BOT 會放的全部，例：bp 全部、bp 音階盒、bp build 石頭 玻璃）、bp status（進度）、bp stop、bp ts [分流]（工地在第幾分流，例：bp ts 37、bp ts here）、bp air [on|off]（空中建築：放完不落地）';
const MAX_TEST_COUNT = 64;

const FLOATING_WORDS = ['懸空', 'air', 'float'];

/** 藍圖有格子還沒載入（離 BOT 超過伺服器視距）。 */
function hasUnloaded(bot, bp) {
    for (const target of bp.blocks.values()) if (!bot.blockAt(target.pos)) return true;
    return false;
}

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

/**
 * 全部蓋後面的方塊名稱 → 選項。沒寫或「全部」→ { all: true }；一種 → { block }；好幾種 → { blocks }。
 * @returns {{all?: boolean, block?: string, blocks?: string[], error?: string}}
 */
function parseBuildArgs(words) {
    const list = words.filter(Boolean);
    if (list.length === 0 || (list.length === 1 && isAllWord(list[0]))) return { all: true };
    const blocks = [];
    for (const word of list) {
        const id = resolveBlockName(word);
        if (!id) return { error: `不認得「${word}」。全部蓋可以用：全部、${supportedText()}` };
        if (!blocks.includes(id)) blocks.push(id);
    }
    return blocks.length === 1 ? { block: blocks[0] } : { blocks };
}

/** 開始全部蓋（名稱打錯回覆主人）。 */
function startFullBuild(bot, words, { reply, stopOtherModes }) {
    const options = parseBuildArgs(words);
    if (options.error) {
        reply(options.error);
        return;
    }
    if (buildMode.isBuildRunning()) {
        reply('建築模式已經在跑了，先 bp stop。');
        return;
    }
    stopOtherModes();
    buildMode.startBuild(bot, options, reply);
}

const CLEAR_WORDS = ['清除', '取消', 'off', 'clear', 'none', '0'];
const HERE_WORDS = ['這裡', '这里', 'here'];

/** bp ts：看／設定工地分流。回傳要回覆主人的文字。 */
function handleSiteShard(bot, word) {
    const fromConfig = siteShard.configShard();
    const configText = fromConfig ? `（SITE_COMMANDS 寫的是 ${fromConfig} 分流）` : '（SITE_COMMANDS 沒寫 /ts）';
    if (!word) {
        const saved = siteShard.savedShard();
        return saved
            ? `🧭 工地分流：${saved}（bp ts 設的）${configText}。改：bp ts 分流編號，改回設定檔：bp ts 清除`
            : `🧭 工地分流：${fromConfig ? `${fromConfig}（照 SITE_COMMANDS）` : '沒設定，不切分流'}。改：bp ts 分流編號、bp ts here`;
    }
    if (CLEAR_WORDS.includes(word.toLowerCase())) {
        const result = siteShard.setSiteShard(null);
        if (!result.ok) return `❌ 清除工地分流失敗：${result.reason}`;
        console.log('🧭 [建築] 工地分流改回照 SITE_COMMANDS');
        return `🧭 工地分流已清除，改回照 SITE_COMMANDS${configText}。`;
    }
    let want;
    if (HERE_WORDS.includes(word.toLowerCase())) {
        want = shard.currentShard(bot);
        if (!want) return '❌ 側邊欄讀不到我在幾分流，請直接寫編號：bp ts 37';
    } else {
        want = Number(word);
        if (!Number.isInteger(want) || want <= 0) return `❌ 分流要寫數字，例：bp ts 37（或 bp ts 這裡、bp ts 清除）`;
    }
    const result = siteShard.setSiteShard(want);
    if (!result.ok) return `❌ 存工地分流失敗：${result.reason}`;
    console.log(`🧭 [建築] 工地分流改成 ${want}`);
    return `🧭 工地分流改成 ${want}：之後去工地先 /ts ${want}，再照 SITE_COMMANDS 其他步驟傳送。`;
}

/**
 * @param {import('mineflayer').Bot} bot
 * @param {string} args bp 後面的文字
 * @param {{reply: (text: string) => void, stopOtherModes: () => void}} hooks
 *   stopOtherModes：開工前停掉挖土、任務等其他模式（由 commands 提供，建築模式本身不認識它們）
 */
async function handleBuildCommand(bot, args, { reply, stopOtherModes }) {
    const [sub = '', ...rest] = args.trim().split(/\s+/);
    const say = (text) => reply(text); // 太長的話 replyMaster 只送精簡版，全文印在小黑窗
    try {
        switch (sub.toLowerCase()) {
            case 'load': {
                const bp = await buildMode.reloadBlueprint(rest.join(' '), { dimension: bot.game && bot.game.dimension, bot, isActive: () => !buildMode.isBuildRunning(), say, beforeTravel: stopOtherModes });
                say(`📐 ${describeBlueprint(bp)}`);
                return;
            }
            case 'check':
            case 'wrong':
            case '錯':
            case '蓋錯': {
                const bp = buildMode.getBlueprint() || await buildMode.reloadBlueprint('', { dimension: bot.game && bot.game.dimension, bot, isActive: () => !buildMode.isBuildRunning(), say, beforeTravel: stopOtherModes });
                if (!(await buildMode.isAtSiteForSure(bot, bp, () => !buildMode.isBuildRunning()))) {
                    const where = `我在 ${bot.game.dimension}，離藍圖 ${Math.round(buildMode.distanceToSite(bot, bp))} 格（藍圖在 ${bp.dimension}）`;
                    // 建築模式在跑（例如在材料站）：不插手，等它回工地
                    if (buildMode.isBuildRunning()) {
                        say(`${where}，建築模式進行中，等它回工地再看（bp status 看進度）。`);
                        return;
                    }
                    // 不在工地：停下其他工作，先傳送過去（/ts 分流 → /homes）再比對
                    say(`🌀 ${where}，先過去再比對。`);
                    stopOtherModes();
                    const isActive = () => !buildMode.isBuildRunning(); // 這段時間開始建築模式就不管了
                    const travel = await buildMode.travelToSite(bot, bp, isActive);
                    if (!isActive()) return;
                    if (!travel.ok) {
                        say(`❌ 到不了工地：${travel.reason}`);
                        return;
                    }
                    await buildMode.pauseAtSite(buildMode.SITE_CONFIG.chunkWaitMs, isActive); // 等區塊載入
                    if (!isActive()) return;
                }
                // 藍圖太大有格子沒載入：飛過去載入，每到一處記下現場，全部記完再比對（建築模式在跑就不飛）
                let view = bot;
                if (!buildMode.isBuildRunning() && hasUnloaded(bot, bp)) {
                    stopOtherModes();
                    const isActive = () => !buildMode.isBuildRunning();
                    const loaded = await loadWholeSite(bot, bp, isActive, { say });
                    if (!isActive()) return;
                    view = loaded.view;
                    if (loaded.unloaded > 0 && loaded.reason) say(`⚠️ 還有 ${loaded.unloaded} 格沒載入：${loaded.reason}，先比對看得到的`);
                }
                // 現場像是還沒收到真的方塊（全是石頭）就重新傳送一次再比（已經飛去載入、讀快照的不用）
                if (view === bot) await buildMode.refreshIfHidden(bot, bp, () => !buildMode.isBuildRunning(), say);
                if (sub.toLowerCase() !== 'check') {
                    const reported = reportWrongBlocks(view, bp);
                    say(reported.text);
                    const alignment = surveyAlignment(view, bp);
                    const hint = staleHint(bp, alignment.checked > 0 ? alignment.matched / alignment.checked : 0, reported.count);
                    if (hint) say(hint);
                    return;
                }
                const report = buildMode.inspect(view, bp);
                console.log(`🔍 [建築] bp check：${buildMode.describeInspect(report)}`);
                const { alignment, ratio, wrong } = report;
                if (report.offset) say(`⚠️ ${buildMode.offsetText(report.offset)}`);
                say(`🔍 全部方塊吻合 ${alignment.matched}/${alignment.checked}（${Math.round(ratio * 100)}%）${wrong > 0 ? `｜蓋錯 ${wrong} 格（BOT 不拆，bp wrong 看座標）` : ''}`);
                for (const text of describeShortage(surveyShortage(view, bp))) say(text);
                const hint = staleHint(bp, ratio, wrong);
                if (hint) say(hint);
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
            case 'build':
                startFullBuild(bot, rest, { reply, stopOtherModes });
                return;
            case 'status': {
                const progress = buildMode.getProgress();
                reply(buildMode.isBuildRunning() ? `🏗️ 建築模式進行中：${progress}` : `建築模式沒在跑。${progress ? `上次：${progress}` : ''}`);
                return;
            }
            case 'stop':
                buildMode.stopBuild();
                reply('收到，已停止建築模式。');
                return;
            case 'ts':
            case '分流':
                reply(handleSiteShard(bot, rest[0] || ''));
                return;
            case 'air':
            case '空中':
                reply(handleAirMode(rest[0] || ''));
                return;
            default: {
                // bp 音階盒、bp 全部、bp 石頭 玻璃：直接當成全部蓋
                const words = [sub, ...rest];
                if (sub && (isAllWord(sub) || resolveBlockName(sub)) && !parseBuildArgs(words).error) {
                    startFullBuild(bot, words, { reply, stopOtherModes });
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

const AIR_ON = ['on', '開', '開啟', '1', 'true'];
const AIR_OFF = ['off', '關', '關閉', '0', 'false'];

/** bp air [on|off]：空中建築模式。 */
function handleAirMode(arg) {
    const word = String(arg).trim().toLowerCase();
    const describe = (on) => (on
        ? '🕊️ 空中建築模式：開。放完不落地（除非腳下 4 格內（手搆得到的距離）就有地板），浮著直接飛去下一格；每輪做完、去材料站、停下時才落地。比較耗飛行時間'
        : '🧱 空中建築模式：關。放完就落地（省飛行時間）');
    if (!word) return `${describe(siteShard.airMode())}（bp air on／bp air off 切換）`;
    const on = AIR_ON.includes(word) ? true : AIR_OFF.includes(word) ? false : null;
    if (on === null) return '用法：bp air on（開）、bp air off（關）、bp air（看目前設定）';
    const saved = siteShard.setAirMode(on);
    if (!saved.ok) return `❌ 存不了設定：${saved.reason}`;
    console.log(`🕊️ [建築] 空中建築模式改成${on ? '開' : '關'}`);
    return `${describe(on)}${buildMode.isBuildRunning() ? '（下一格就照新設定）' : ''}`;
}

module.exports = { handleBuildCommand, handleSiteShard, handleAirMode, parseTestArgs, parseBuildArgs, USAGE };
