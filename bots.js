// 控制台（啟動控制台.bat）要開哪些 BOT：最多兩個，每個一個分頁。改完重開控制台才會生效。
//
// id：分頁代號（英文、數字），不能重複
// username：遊戲帳號；第一個不寫就用 config.js 的 BOT_OPTIONS.username
// autoStart：打開控制台時自動啟動；false 的話到分頁按「啟動 BOT」
// retreatOnDamage：true 的話只要掉一次血就回基地（任務 /qskip）、吃飽回滿血再出發，保護不能死的帳號；
//                  不寫就照 config.js 的 DAMAGE_RETREAT.enabled
//
// 其他設定（主人 ID、伺服器、tasks.js、箱子告示牌）兩個 BOT 共用 config.js。
// 記錄檔：第一個 BOT 照舊寫在 logs/，第二個寫在 logs/帳號名稱/。
// 第二個帳號第一次啟動要微軟登入：分頁上方會顯示網址和代碼，之後會記住。
module.exports = [
    { id: 'main', autoStart: true },

    // 第二個 BOT：把下面這行最前面的 // 拿掉，username 改成第二個帳號
    // { id: 'bot2', username: '第二個帳號', autoStart: false, retreatOnDamage: true },
];
