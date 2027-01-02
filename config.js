// 共用的預設值（會進 git）。自己的帳號、基地、傳送點請寫在 config.local.js，不要改這裡：
// 第一次用：複製 config.local.example.js 改名成 config.local.js，照裡面的說明填。
// config.local.js 有寫的欄位會蓋過這裡（物件一層層合併，陣列整個換掉），沒寫的照這裡的預設值。
const { buildConfig } = require('./src/core/configLoader');

module.exports = buildConfig({
    MY_MASTER_ID: '',                      // 主人的遊戲 ID（寫在 config.local.js）
    WARP_BASE_COMMAND: '',                 // 回基地的指令，例如 '/warp 你的基地'（寫在 config.local.js）
    RTP_COMMAND: '/rtp',                   // 隨機傳送指令
    TELEPORT_WAIT_MS: 7000,                // 傳送後等待區塊載入的緩衝
    MASTER_NOTIFY: false,                  // BOT 主動私訊主人（失敗提醒、上線、卡住跳過…）預設開不開；執行中私訊 notify 切換

    // 任務模式（任務內容設定在 tasks.js）
    TASK_AUTO_START: true,                 // true：程式啟動後第一次登入就自動進入任務模式（MASTER_NOTIFY 開著才私訊主人）；false：私訊 task 才開始
    TASK_HOME_COMMAND: null,               // 任務完成、發完獎後回家待命的指令；沒寫就用 WARP_BASE_COMMAND
    // 每日任務額度：每天最多 LIMIT 個；RESERVE > 0 時，解到 LIMIT - RESERVE 個就先不接，最後 RESERVE 個留到鑽石時段。
    // 目前 RESERVE: 0（不保留）：伺服器約 21:30 重置任務數，重置後一開始就是鑽石時段，結尾不會是鑽石，不用留。
    // 今天解了幾個是數今天記錄檔裡的「💵 [收入]」（手動解的不算，且是照電腦日期、午夜歸零，跟伺服器重置時間不同）
    TASK_DAILY: { LIMIT: 120, RESERVE: 0, DIAMOND_START: '22:00' },
    SET_HOME_COMMAND: '/sethome',          // 私訊 sethome 時 BOT 送出的指令（後面接 home 名稱）
    HOME_COMMAND: '/homes',                // 傳送到 home 的指令，回報時組成 tasks.js 可用的 cmd
    // tasks.js 用到的自己的傳送點（寫在 config.local.js）。沒填的地點，用到它的任務會直接 /qskip 跳過
    TASK_PLACES: {
        cobbleHome: '',                    // 鵝卵石出料口旁邊的 home（合成物品時消耗 鵝卵石），例如 '/homes stone'
        animalArea: ''                     // 放「釣竿飼料區」箱子的地方（釣魚、繁殖），例如 '/warp 某處'
    },

    // 挖土模式背包滿了，雜物丟到哪裡（傳送過去丟完再 /back）；沒寫就用 WARP_BASE_COMMAND
    TOSS_WARP_COMMAND: null,

    // 自動合成（私訊或控制台：make 中繼器 256；不寫數量做到材料用完）：先看附近有沒有「SIGN_OWNER 合成區」告示牌，
    // 有就開工，沒有就依序送 STATION_COMMANDS 傳送到合成區（wait 是送出後等幾秒）。從告示牌箱子拿剛好夠的材料，
    // 合成後放進成品箱，一輪一輪做。箱子上的告示牌只要包含下面的字（石頭、紅石…），不用寫擁有者。
    // 發射器（make 發射器 64）也有專用配方：先用木棒、線做弓再做發射器，材料箱告示牌寫 鵝卵石、紅石、木棒、線。
    // 中繼器、發射器以外的物品（make 儲物箱 64、make chest）照遊戲配方做：告示牌寫材料的中文全名或英文 ID（例如 橡木材、oak_planks），
    // BOT 每輪先掃描合成區的告示牌，材料都有箱子才開工，不然回覆缺哪些材料
    // 3×3 合成直接點合成區放的工作台（BOT 附近 8 格內）；合成區沒放工作台才用身上的隨身工作台（沒有會從材料箱拿）
    MAKE: {
        STATION_SIGN: '合成區',              // 合成區的告示牌（不用貼在箱子上，附近 16 格內看得到就好）
        STATION_COMMANDS: null,              // 傳送到合成區的指令；沒寫就只送 WARP_BASE_COMMAND
        OUTPUT_SIGN: '成品',
        MATERIAL_SIGNS: { stone: '石頭', redstone: '紅石', stick: '木棒', cobblestone: '鵝卵石', string: '線' }, // 中繼器、發射器的材料箱
        ROUND_MAX: 128                       // 一輪最多做幾個（背包空間不夠會自動少做）
    },

    // 受傷撤退（保護不能死的帳號）：開著時只要掉一次血，就停下手邊的事 → warp 回基地 → 任務模式再 /qskip 跳過
    // → 吃到飽食度滿、血回滿 → 繼續原本在做的事（任務、挖土、建築）。身上沒吃的會去裝備區箱子拿牛排。
    // 用控制台開的 BOT 照 BOTS 的 retreatOnDamage 決定開不開（沒寫才看這裡的 enabled）
    DAMAGE_RETREAT: {
        enabled: false,
        warp: null,                        // 撤退回去的地方；沒寫就用 WARP_BASE_COMMAND
        escape: '/rtp',                    // 回基地前先隨機傳送離開危險的地方（虛空、怪、岩漿…）；'' 就不送
        qskip: true,
        healWaitMaxMs: 5 * 60 * 1000       // 等血回滿最多等這麼久，超過就照樣出發
    },

    // 修補附魔（任務模式）：任務結束、借的東西還完後，身上有「修補」附魔、耐久剩不到一半的工具／武器／盔甲，
    // 就 warp 到經驗農場站著吸經驗修好再回家。站 1 分鐘耐久完全沒動（人太多、農場壞了）就放棄，
    // 回裝備區把磨損的換成箱子裡耐久比較好的，任務繼續；放棄後 30 分鐘內不再去
    MEND_REPAIR: {
        enabled: true,
        warp: '/warp zRU5H_2'
    },

    // 防摔傷（跟 Wurst 這類 Mod 的 NoFall 一樣，廢土不擋）：往下掉超過 triggerBlocks 格，送給伺服器的移動封包就說「站在地上」，
    //   伺服器的摔落距離歸零、落地不扣血。1/1 08:16 終界被打後還在往下掉，/rtp 傳走後落地摔死，就是防這個
    NO_FALL: {
        enabled: true,
        triggerBlocks: 2
    },

    // 殺戮光環：
    //   常駐（enabled）：一邊做事（整理倉庫、蓋房子、走路）一邊打身邊的敵對生物；不轉頭、不換武器，開著箱子、吃東西時不打，
    //   被打會整群反擊、打不贏的（殭屍化豬布林、終界使者、伏守者…）和玩家不打。任務的定點擊殺在跑時讓給它
    //   reach、maxTargets 定點擊殺也照這個（任務規則寫了 radius 照規則）。超過 safeReach 的攻擊、同時打的第 2 隻以後，
    //   伺服器連續 6 次沒算打中就自動退回 safeReach、一次打 1 隻（印 LOG，這次開機都用安全設定）
    KILL_AURA: {
        enabled: true,
        reach: 3.5,
        safeReach: 2.9,
        maxTargets: 3,
        cooldownMs: 650
    },

    // 自動吃飯（常駐，任務、建築、合成、待命都會吃；挖土模式有自己的吃飯步驟、受傷撤退時由撤退流程吃）：
    // 飽食度 ≤ hungry 就吃；受傷時飽食度 < hurtFood 也吃（飽食度 18 以上才會自己回血）。
    // 吃完換回原本拿的東西。任務做完回基地時，牛排少於 restockBelow 會去「裝備區」箱子補到一組
    AUTO_EAT: {
        enabled: true,
        hungry: 14,
        hurtFood: 18,
        restockBelow: 16
    },

    // 自動分類倉儲（任務存倉、私訊 storage 都走這套；沒設定格子（ORIGIN 沒填、也沒 sortsetup）就照舊回基地塞「倉儲區」箱子）：
    // 送 COMMAND 到地下倉儲區 → 廢裝備（皮鐵金鎖鏈盔甲、木石鐵金的劍斧鋤）丟垃圾桶 → 其他每種物品裝進界伏盒，
    // 放進那種物品專屬的箱子（盒裝混搭散裝：最上層箱子空格超過一半就直接散裝放，剩一半以下才把身上剩下的散裝裝進界伏盒（箱子裡已經放的不動），
    // 界伏盒佔超過一半就往上多疊一個箱子放散裝）。新物品 BOT 自己在下一個空格子放箱子、正面貼告示牌；
    // 箱子滿了往上疊到 MAX_LAYERS 層，疊滿私訊主人該清理了。哪種物品在哪一格記在 MAP_FILE（BOT 自己寫，不進 git）。
    // CHEST：每格放小箱子（'single'，預設）或大箱子（'double'，一次用 2 個儲物箱，SPACING 要改 3）。
    //   小箱子裝 27 個界伏盒（約 4.7 萬個物品），疊 3 層 81 個；大部分物資一個小箱子都裝不滿，用小箱子倉庫小很多
    // 門口放這些箱子，告示牌寫 SIGN_OWNER 加上 SUPPLY／TRASH_SIGN 的字：
    //   櫻花原木（SUPPLY.wood，放櫻花原木）＋旁邊一個工作台：儲物箱、告示牌 BOT 自己做，做多的、沒用完的木板木棍放回這箱，下次直接拿
    //   空界伏盒、垃圾桶（箱子／漏斗都行）
    //   暫存區（SUPPLY.stash，全空的箱子）：背包太滿做不了箱子時，BOT 先把幾種東西暫放這裡，分類完拿回來（沒有就暫放原木箱）
    //   佇列區（QUEUE_SIGN，可以好幾個箱子）：塞雜物（含裝了東西的界伏盒），私訊 sortqueue 讓 BOT 搬出來分類；
    //     只裝一種的界伏盒整盒放進那種物品的箱子，混裝的在 BOT 旁邊空地放下打開拿出來，拆空的放回空界伏盒箱
    //   （沒放原木箱就照舊從「空箱子」「空告示牌」兩個箱子拿現成的。想換木頭改 CRAFT_WOOD，例如 'oak'，告示牌字也跟著改）
    // 格子：ORIGIN 是第一格箱子的座標（最下層；大箱子是「左半邊」，右半邊在它往 ROW_DIR 一格）。同一排往 ROW_DIR 每 SPACING 格一個
    // （小箱子 SPACING 2 = 中間空 1 格，不然會跟旁邊的合成大箱子；大箱子佔 2 格寬，SPACING 3），一排 PER_ROW 個，
    // 滿了往 NEXT_ROW_DIR 隔 ROW_SPACING 格開下一排（2 = 一排箱子、一排走道）。
    // 箱子正面朝 FACING，BOT 站在箱子（左半邊）正面那格操作，正面那格的左右要空著（界伏盒放那裡打開裝東西）。
    // 倉庫要挖多大（地板到天花板中間）：
    //   寬（ROW_DIR 方向）= (PER_ROW - 1) × SPACING + 1（大箱子 + 2）；深（NEXT_ROW_DIR 方向，含第一排前面的走道）= (ROWS - 1) × ROW_SPACING + 2；
    //   高 = MAX_LAYERS 格（疊 3 層就要 3 格高的空氣）。預設小箱子 10 × 10 格 → 寬 19、深 20、高 3，放得下 100 種物品，
    //   每種最多 3 層 = 81 個界伏盒。倉庫小就把 PER_ROW、ROWS 改小（例如 6 × 4 → 寬 11、深 8，24 種）。
    // 出發前身上沒有鎬子（敲界伏盒用）會先回基地裝備區拿一把
    // 懶人設定（不用填 ORIGIN、方向）：在倉庫角落用 CORNER_BLOCK（預設綠寶石方塊）排一個 L，私訊 sortsetup。
    //   長邊＝一排箱子延伸的方向、短邊＝一排一排往後的方向，箱子背對 L、正面朝 L 裡面；
    //   L 擺在地板上 → 第一個箱子在轉角斜對面那格；L 嵌在地板裡 → 第一個箱子在轉角上面。
    //   BOT 會量空地自己決定一排幾個、幾排（sortsetup 6 4 可以限制最多 6 個 × 4 排），結果記在 MAP_FILE。config 填了 ORIGIN 就照 config
    SORT: {
        COMMAND: '/homes storage',
        WAIT: 7,                             // 傳送後等幾秒
        SHARD: null,                         // 倉庫在第幾分流（例如 37）：出發前讀側邊欄，不在就送 /ts 37 切過去再傳送；null 不切
        AUTO_SETUP: true,                    // 這台電腦還沒有倉庫設定（換電腦）時，存倉前自動 sortsetup 一次；每趟到倉儲區也照告示牌對齊清單
        ORIGIN: null,                        // [x, y, z]（寫在 config.local.js）
        FACING: 'north',                     // east／west／south／north（東西南北也可以）
        ROW_DIR: 'east',
        NEXT_ROW_DIR: 'south',
        CHEST: 'single',                     // 'single' 小箱子；'double' 大箱子（SPACING 改 3）
        SPACING: 2,                          // 小箱子 1 格 + 空 1 格（至少 2）
        ROW_SPACING: 2,                      // 一排箱子、一排走道（至少 2）
        PER_ROW: 10,
        ROWS: 10,
        MAX_LAYERS: 3,
        SUPPLY: { chest: '空箱子', sign: '空告示牌', shulker: '空界伏盒', wood: '櫻花原木', stash: '暫存區' },
        QUEUE_SIGN: '佇列區',
        CRAFT_WOOD: 'cherry',                // 原木箱的木頭：cherry → 櫻花原木做櫻花木板、櫻花木告示牌
        TRASH_SIGN: '垃圾桶',
        MAP_FILE: 'storage-map.json',
        CORNER_BLOCK: 'emerald_block'          // sortsetup 找的 L 型標記方塊
    },

    // 閒置任務：沒事做時（任務模式沒任務可接、其他工作做完）不在基地等，去待機點待機，新任務來了再回基地（TASK_HOME_COMMAND）接。
    // 例如讓刷怪塔一直有玩家在附近。待機點每個帳號分開寫在 config.local.js 的 BOTS：
    //   { id: 'main', username: '帳號', idleSpot: { shard: 37, command: '/homes tower' } }（shard 不用切分流就不寫）
    // 沒寫 idleSpot 的帳號沒有閒置任務，照舊在基地等。enabled: false 全部關掉。傳送失敗（沒設這個 home）retryMs 內不再試
    IDLE_SPOT: { enabled: true, retryMs: 10 * 60 * 1000 },

    // 瞬移：分類倉儲走路、建築飛行（和材料站走路）時，路線上直線沒擋的那段一 tick 移動好幾格。
    // 先私訊 tptest 測伺服器准不准，成功才打開；被伺服器拉回多半只是 LAG，照樣瞬移；10 分鐘內被拉回 10 次印提醒，20 次才這次開機改用走的
    BLINK: false,

    // 告示牌需同時包含擁有者與關鍵字，才會被視為對應的箱子（擁有者通常寫 BOT 的帳號，寫在 config.local.js；'' 代表不用寫擁有者）
    SIGN_OWNER: '',
    STORAGE_SIGN_KEYWORD: '倉儲區',
    SUPPLY_SIGN_KEYWORD: '裝備區',
    TASK_SUPPLY_SIGN_KEYWORD: '釣竿飼料區', // 任務 take 步驟預設去拿東西的箱子（釣竿、飼料）

    // 建築模式（私訊 bp）：照 Litematica 投影蓋，程式在 src/build
    BUILD: {
        // Litematica 設定資料夾（遊戲的 .minecraft/config/litematica），裡面記著投影擺在哪（寫在 config.local.js）
        LITEMATICA_CONFIG_DIR: '',
        LITEMATICA_WORLD: 'jp.mcfallout.net', // Litematica 設定檔名裡的伺服器名稱（litematica_這段_dim_….json）
        // 材料站：warp 過去 BOT 會站在 standY，找 markerY 那層的樣品方塊，同一個 x、z 的 boxY 是放那種材料的界伏盒
        MATERIAL_STATION: { warp: '', standY: 46, markerY: 40, boxY: 45 },
        // 從材料站回到藍圖那裡的指令，依序送出，wait 是送出後等幾秒；空的話要主人用 /tpahere 帶 BOT 過去
        // 例：[{ cmd: '/ts 97', wait: 10 }, { cmd: '/homes 某個home', wait: 7 }]（換分流比一般傳送久，多等一點）
        SITE_COMMANDS: [],
        // 到工地後確保領地安全模式開著（不生怪）。/csafe 是開關切換：回覆含 offText 代表剛被關掉，會再送一次
        SAFE_MODE: { cmd: '/csafe', keyword: '安全模式', onText: '已開啟', offText: '已關閉', replyWaitMs: 4000 },
        // 飛不過去時切觀察者模式穿牆的指令（開關切換；一樣消耗飛行時間，只在卡住時用）
        SPECTATOR_CMD: '/cgm',
        // 全部蓋自己結束後（蓋完、出錯、缺料停下…，主人 stop 的不算）：先 WARP_BASE_COMMAND 回基地，等 taskDelayMs 自動開始任務模式
        AFTER_BUILD: { warpBase: true, taskDelayMs: 60 * 1000 },
        TEST_COUNT: 5 // bp test 沒寫個數時做幾個
    },

    // 小黑窗顯示哪些聊天訊息：
    //   'all'     全部（確認訊息格式時用，公頻多時會洗版）
    //   'related' 只顯示含主人 ID 或 BOT 名稱的訊息
    //   'off'     不顯示
    CHAT_LOG: 'related',

    // 斷線重連：每次失敗延遲加倍，直到上限
    RECONNECT_BASE_DELAY_MS: 15000,
    RECONNECT_MAX_DELAY_MS: 300000,

    BOT_OPTIONS: {
        host: 'jp.mcfallout.net', // 台灣主站：mcfallout.net
        port: 25565,
        username: '',             // 不用填：帳號寫在 config.local.js 的 BOTS（第一個 BOT 的帳號會自動放進來）
        auth: 'microsoft',
        version: '1.20.4'
    },

    // 控制台（啟動控制台.bat）要開哪些 BOT：最多兩個，每個一個分頁。改完重開控制台才會生效。
    //   id：分頁代號（英文、數字），不能重複
    //   username：遊戲帳號（每個都要寫；舊設定第一個沒寫的話用 BOT_OPTIONS.username）
    //   autoStart：打開控制台時自動啟動；false 的話到分頁按「啟動 BOT」
    //   idleSpot：閒置任務的待機點 { shard, command }（見 IDLE_SPOT）；不寫就在基地待命
    //   retreatOnDamage：true 的話只要掉一次血就回基地（任務 /qskip）、吃飽回滿血再出發，保護不能死的帳號；
    //                    不寫就照 DAMAGE_RETREAT.enabled
    // 其他設定（主人 ID、伺服器、tasks.js、箱子告示牌）兩個 BOT 共用。
    // 直接開小黑窗（不用控制台）時登入第一個 BOT 的帳號。
    // 記錄檔：第一個 BOT 照舊寫在 logs/，第二個寫在 logs/帳號名稱/。
    // 第二個帳號第一次啟動要微軟登入：分頁上方會顯示網址和代碼，之後會記住。
    BOTS: [
        { id: 'main', autoStart: true }
    ]
});
