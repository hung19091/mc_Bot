// 控制台整合測試用的假 BOT：回報狀態（帳號用控制台給的）、把收到的指令印出來，控制台關掉就結束。
console.log(`假 BOT 啟動，記錄資料夾：${process.env.MC_BOT_LOG_DIR || '預設'}`);
// 帳號結尾是 _LOGIN 的一直停在「等微軟登入」（測登入按鈕用）
const online = !String(process.env.MC_BOT_USERNAME).endsWith('_LOGIN');
const report = () => process.send({ type: 'status', status: { online, username: process.env.MC_BOT_USERNAME, mode: 'idle', notify: false } });
process.send({ type: 'msa', uri: 'https://microsoft.com/link', code: 'ABCD1234' });
report();
process.on('message', (message) => {
    console.log(`收到指令：${message.text}`);
    report();
});
process.on('disconnect', () => process.exit(0));
setInterval(() => {}, 1000);
