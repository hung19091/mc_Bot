// 跑測試時先載入這個檔（runTests.cjs 會帶上）：讓 config.js 讀測試用的固定設定，不讀自己電腦上的 config.local.js。
const path = require('path');

process.env.MC_BOT_CONFIG_LOCAL = path.join(__dirname, 'config.fixture.js');
