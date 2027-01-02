// 自己的設定範本。最簡單的方法：雙擊「啟動控制台.bat」，第一次會跳出設定畫面，填完按儲存就會幫你寫好 config.local.js。
// 不用控制台的話：複製這個檔案、改名成 config.local.js，把下面的「你的…」換成自己的資料。
// config.local.js 不會進 git（帳號、基地位置不會被分享出去）。
// 這裡有寫的欄位會蓋過 config.js 的預設值，沒寫的照預設值；其他可以改的設定看 config.js 的說明。
// 微軟帳號不用寫：第一次啟動時小黑窗（或控制台）會給一個網址和代碼，用瀏覽器登入就好，之後會記住。
module.exports = {
    // ===== 一定要填 =====
    MY_MASTER_ID: '你的主帳號ID',          // 你的主要遊戲 ID：BOT 只聽這個人的私訊
    WARP_BASE_COMMAND: '/warp 你的基地',   // 回基地的指令（任務回家、存倉、補裝備、受傷撤退都會用）

    // 要開哪些 BOT（最多兩個，控制台每個一個分頁）。第一個是主要的 BOT，直接開小黑窗時也是登入這個
    //   autoStart: false → 打開控制台時先不啟動；retreatOnDamage: true → 掉血就回基地（保護不能死的帳號）
    // 第二個帳號把 // 拿掉再改帳號
    BOTS: [
        { id: 'main', username: '你的BOT帳號', autoStart: true },
        // { id: 'bot2', username: '第二個帳號', autoStart: false, retreatOnDamage: true },
        // 閒置任務：沒事做時去這個帳號的待機點等（不寫就在基地等），例如 idleSpot: { shard: 37, command: '/homes tower' }
    ],

    // ===== 箱子告示牌 =====
    // 倉儲區、裝備區、釣竿飼料區的告示牌要同時寫「擁有者」和區域名稱，例如兩行寫「你的BOT帳號」「裝備區」
    SIGN_OWNER: '你的BOT帳號',

    // ===== 用到才填（不填也能跑） =====
    // tasks.js 裡用到自己傳送點的任務；沒填的地點，那幾個任務會直接 /qskip 跳過
    TASK_PLACES: {
        cobbleHome: '',                    // 鵝卵石出料口旁邊的 home，例如 '/homes stone'
        animalArea: ''                     // 放「釣竿飼料區」箱子的地方
    },
    // TOSS_WARP_COMMAND: '/warp 丟垃圾的地方', // 挖土背包滿了去哪裡丟雜物（沒寫就回基地丟）

    // 自動合成：傳送到合成區的指令（沒寫就只送 WARP_BASE_COMMAND）
    // MAKE: { STATION_COMMANDS: [{ cmd: '/warp 你的基地', wait: 7 }, { cmd: '/homes 合成區的home', wait: 7 }] },

    // 自動分類倉儲：第一格箱子的座標（填了才會用；門口要放櫻花原木（旁邊放工作台）、空界伏盒、垃圾桶三個告示牌箱子，說明見 config.js 的 SORT）
    // SORT: { COMMAND: '/homes storage', SHARD: 37, ORIGIN: [0, 64, 0], FACING: 'north', ROW_DIR: 'east', NEXT_ROW_DIR: 'south' },  // SHARD：倉庫在第幾分流（存倉前不在就 /ts 切過去）
    // 懶人做法：不用寫 SORT.ORIGIN，在倉庫角落用綠寶石方塊排一個 L，私訊 sortsetup（說明見 config.js 的 SORT）
    // 倉庫小的話改 PER_ROW（一排幾個箱子）、ROWS（幾排），倉庫大小算法見 config.js 的 SORT 說明

    // 瞬移（分類倉儲、建築移動用）：私訊 tptest 測試成功才打開
    // BLINK: true,

    // 建築模式（bp）：Litematica 設定資料夾、材料站、回工地的指令
    // BUILD: {
    //     LITEMATICA_CONFIG_DIR: 'C:\\Users\\你\\AppData\\Roaming\\.minecraft\\config\\litematica',
    //     MATERIAL_STATION: { warp: '/warp 材料站' },
    //     SITE_COMMANDS: [{ cmd: '/homes 工地', wait: 7 }]
    // },
};
