// 控制台整合測試用的假 BOT：回報狀態、把收到的指令印出來，控制台關掉就結束。
console.log('假 BOT 啟動');
const report = () => process.send({ type: 'status', status: { online: true, username: 'FAKE', mode: 'idle', notify: false } });
process.send({ type: 'msa', uri: 'https://microsoft.com/link', code: 'ABCD1234' });
report();
process.on('message', (message) => {
    console.log(`收到指令：${message.text}`);
    report();
});
process.on('disconnect', () => process.exit(0));
setInterval(() => {}, 1000);
