const test = require('node:test');
const assert = require('node:assert');
const { describeResult } = require('./payout');

const info = { taskName: '【銅製工藝】 IV', reward: 6222 };

test('有本金時拆成本金＋加碼', () => {
    assert.strictEqual(
        describeResult(info, 1000000, 1010000),
        '✅ 任務 【銅製工藝】 IV 完成，綠寶石 +10,000（本金 6,222＋加碼 3,778），餘額 1,010,000。'
    );
});

test('收入少於本金時不拆', () => {
    assert.match(describeResult(info, 1000000, 1003000), /\+3,000，餘額/);
});

test('沒增加或讀不到餘額時說明原因', () => {
    assert.match(describeResult(info, 1000000, 1000000), /沒有增加/);
    assert.match(describeResult(info, null, 1000000), /讀不到綠寶石餘額/);
});

test('抽獎 LOG：拉霸轉動中不印，開出結果印一行（第幾抽、結果、倍率）；同一個結果連送只印一次，連兩抽一樣的也各印；之後的連擊標題不掛第幾抽', () => {
    const { createLotteryLogger } = require('./payout');
    const out = [];
    const lottery = createLotteryLogger((line) => out.push(line));
    const spin = (n, result, rate) => {
        for (let i = 0; i < 5; i++) {
            lottery.onTitle('§f§k88§f§k88§f§k88', 'subtitle');
            lottery.onTitle(`§a拉霸中 (${n}/5)`, 'title');
        }
        for (let i = 0; i < 3; i++) {
            lottery.onTitle(`§8§l✖ (${rate}) §8§l✖`, 'subtitle');
            lottery.onTitle(`§8§l${result}`, 'title');
        }
    };
    spin(1, '煤炭級', 'x0.2');
    spin(2, '煤炭級', 'x0.2');
    lottery.onTitle('§e啟用 5 次冷卻斬擊！', 'subtitle');
    lottery.onTitle('§6任務連擊 x5', 'title');
    lottery.onTitle('§6任務連擊 x5', 'title');
    assert.deepStrictEqual(out, [
        '🎰 [抽獎] 第 1/5 抽：煤炭級（✖ (x0.2) ✖）',
        '🎰 [抽獎] 第 2/5 抽：煤炭級（✖ (x0.2) ✖）',
        '🎰 [抽獎] 任務連擊 x5（啟用 5 次冷卻斬擊！）'
    ]);
});

test('抽獎標題是 NBT 物件（有顏色、分段）時轉成文字，不會變成 [object Object]', () => {
    const nbt = require('prismarine-nbt');
    const { createLotteryLogger, titleText } = require('./payout');
    const bot = { registry: require('prismarine-registry')('1.20.4') };
    const comp = nbt.comp({ text: nbt.string(''), extra: nbt.list(nbt.comp([{ text: nbt.string('任務連擊 '), color: nbt.string('gold') }, { text: nbt.string('x5') }])) });
    assert.strictEqual(titleText(bot, comp.value), '任務連擊 x5');
    assert.strictEqual(titleText(bot, '§a拉霸中 (1/5)'), '§a拉霸中 (1/5)');
    const out = [];
    const lottery = createLotteryLogger((line) => out.push(line), (raw) => titleText(bot, raw));
    lottery.onTitle(comp.value, 'title');
    assert.deepStrictEqual(out, ['🎰 [抽獎] 任務連擊 x5']);
});
