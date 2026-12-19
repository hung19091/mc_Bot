// 1.21.3 以後的版本，玩家按了哪些鍵（前後左右、跳、蹲、衝刺）會用 player_input 封包整組送給伺服器，
// 伺服器的插件可以讀「是不是按著跳躍」（例如要長按才跳得高）。mineflayer 只在蹲下時送這個封包、
// 而且只帶 shift，伺服器看到的跳躍永遠是沒按。這裡改成任何按鍵變動都送一次完整的按鍵狀態。
// 1.20.4 以前沒有這個封包（伺服器靠 ViaVersion 轉譯也拿不到跳躍按鍵），不做任何事。

const INPUT_FLAGS = { forward: 'forward', back: 'backward', left: 'left', right: 'right', jump: 'jump', sneak: 'shift', sprint: 'sprint' };

/** 目前按鍵狀態轉成 player_input 的欄位。 */
function inputsFromControls(controlState) {
    const inputs = {};
    for (const [control, flag] of Object.entries(INPUT_FLAGS)) inputs[flag] = Boolean(controlState[control]);
    return inputs;
}

/** 建立 bot 後呼叫一次（要在 mineflayer 內建的物理插件之後，createBot 回傳時就已經裝好了）。 */
function installPlayerInputSync(bot) {
    const original = bot.setControlState;
    bot.setControlState = (control, state) => {
        const before = bot.controlState[control];
        original(control, state);
        if (before === state || !bot.supportFeature || !bot.supportFeature('newPlayerInputPacket')) return;
        bot._client.write('player_input', { inputs: inputsFromControls(bot.controlState) });
    };
}

module.exports = { installPlayerInputSync, inputsFromControls };
