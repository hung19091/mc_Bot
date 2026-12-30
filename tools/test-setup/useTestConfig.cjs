// 跑測試時先載入這個檔（runTests.cjs 會帶上）：讓 config.js 讀測試用的固定設定，不讀自己電腦上的 config.local.js。
const path = require('path');

process.env.MC_BOT_CONFIG_LOCAL = path.join(__dirname, 'config.fixture.js');
// 建築的工地分流（bp ts）存檔：不要讀寫自己電腦上的 build-site.json
process.env.MC_BOT_BUILD_SITE_FILE = path.join(require('os').tmpdir(), `mc-bot-test-build-site-${process.pid}.json`);
