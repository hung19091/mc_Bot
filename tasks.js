// 任務設定：遇到新任務就在這裡加一段，不用改程式。
//
// match：側邊欄「任務」＋「目標」裡包含這段字就套用（忽略空白）；寫成陣列代表每一段都要包含。
//        由上往下找，用第一個符合的。
//
// 三種處理方式擇一：
//   skip: true     直接 /qskip
//   idle: true     原地不動，等任務自己結束或換掉
//   steps: [...]   依序執行下列步驟，做完後等任務完成 → 等抽獎發完 → 私訊回報 → 回家
//   steps 再加 storeAfter: true：任務完成後改成回基地存倉（只存東西，存完在基地待命，不挖土）
//
// 步驟（每一步都可以再加 wait: 秒數，做完後等待）：
//   { cmd: '/ts 1', wait: 3 }                     送出指令或聊天
//   { wait: 5 }                                   單純等待
//   { goto: [x, y, z], face: [左右, 上下] }        走到這格正中央站好；face 是 F3 的 Facing 角度，可省略
//                                                 near: 3 不用精準踩點，走到離這格 3 格內就好（往那個方向靠近）
//                                                 伺服器准飛（領地飛行）且距離 8 格以上會直接飛過去落地；有跳躍提升 II 時會規劃往上跳 2 格
//   { stay: [x, y, z], face: [左右, 上下] }        跟 goto 一樣走過去站好，然後站著不動直到任務結束（被推開會踏回來、轉回方向）
//   { face: [左右, 上下] }                         原地轉向
//   { click: '傳送', wait: 5 }                     點選目前選單視窗裡名稱或說明包含這段字的格子；
//   { click: 13 }                                  寫數字就點那個槽位。指令跳出視窗時小黑窗會列出每一格
//   { farm: 'potato', at: [x, y, z] }             定點採收這格作物，直到任務結束（站立點用上一個 goto）
//   { harvest: ['方塊名稱', ...], radius: 12, mature: true }
//                                                 以目前位置為中心、半徑內找這些方塊來採，夠不到就走過去，直到任務結束；
//                                                 mature: true 只採成熟的（有 age 屬性的方塊要到最大值）；
//                                                 notOn: ['end_stone'] 長在這些方塊上的不採（例如作物根部）
//                                                 fixed: true 定點採集：只採站著夠得到的、不走動，被伺服器擋下也不等 5 分鐘
//                                                 （通常搭配 stay 站好位置；方塊名稱注意是 potatoes、carrots 這種複數）
//                                                 rightClick: true 右鍵採果實、不破壞方塊（甜莓叢、螢光莓藤），只挑有果實的，植物留著再長
//                                                 tool: 'shears' 固定拿這個工具採（藤蔓要剪刀才會掉落）；壞了就從第一步重來（開頭要有 take 去借）
//   { dig: ['end_stone'], radius: 16, maxDepth: 1 }
//                                                 破壞方塊（不是收穫作物）：以目前位置為中心挖這些方塊，夠不到就走過去，直到任務結束；
//                                                 挖之前自動換上最適合的工具，不會挖自己腳下踩的方塊。鎬子壞了不徒手挖：
//                                                 回基地從裝備區補鎬子，再從第一步重來（補不到就關掉任務模式私訊主人）
//                                                 maxDepth: 1 最多挖到腳下 1 格深（只挖地表），避免越挖越深困在坑裡
//                                                 craft: 'end_stone_bricks' 每挖一格就撿掉落物，材料夠就用背包合成這個物品
//                                                 rtp: true 附近 30 秒找不到可挖的、或連續 5 次失敗，就自動 /rtp 換地方（至少隔 1 分鐘）
//                                                 maxDepth／craft／rtp 只能用在 dig；mature／notOn／fixed 只能用在 harvest
//   { craft: 'polished_basalt' }                  原地合成：站著不動，素材送到身邊自動撿起，夠了就用背包 2×2 合成，直到任務結束
//                                                 3×3 配方（例如 furnace）要身上有工作台：拿著工作台 Shift + 左鍵開隨身工作台合成（前面用 take 借）
//                                                 whenFull: true 背包撿滿、或材料夠任務還差的量才合成；away: '/back' 合成前送這個指令離開出料口、合成完再送一次回來
//                                                 去、回不同指令再加 back：away: BASE, back: '/back'（回基地合成，合成完 /back 回出料口）
//                                                 （前面用 stay 站好位置；不用工作台的配方才行）
//   { craftCycle: 'redstone_block', from: 'redstone', sign: '紅石', stacks: 9, shard: 37, station: '/homes craft' }
//                                                 合成循環：材料合成後還能拆回來的（紅石粉 ↔ 紅石方塊），一直來回合成直到任務結束。
//                                                 切到 shard 分流、送 station 到合成區，從告示牌有 sign 字的箱子拿 stacks 組材料，
//                                                 點合成區的工作台合成、背包拆回來；拿的材料任務結束放回同一個箱子。
//                                                 材料不夠去地下倉儲拿再回來；倉儲也沒有就寫卡住記錄、/qskip 跳過
//   { store: true }                               回基地把身上雜物存進倉儲箱（工具、牛排留在身上）
//                                                 只適合放在最前面（出發前清背包）。任務完成後存倉請在規則寫 storeAfter: true，
//                                                 放在 dig／harvest 這類背景工作後面會剛開始做就回基地（重新讀取時會警告）
//   { bonemeal: true }                            站在原地拿骨粉右鍵夠得到的樹苗，直到任務結束（站立點用上一個 goto，
//                                                 被擠開會走回去；身上沒骨粉就等）。只催熟特定方塊：bonemeal: ['oak_sapling']
//   { attack: ['pillager'] }                      站在原地攻擊打得到的這些怪物（自動換上最好的劍或斧頭），直到任務結束；
//                                                 不追怪，被推開會踏回站立點（上一個 goto）。攻擊距離預設 2.9 格（量到怪物碰撞箱，跟原版一樣），可加 radius: 3
//                                                 5 秒沒看到目標就先清打得到的雜怪（不打殭屍化豬布林、終界使者這類會反擊的）
//                                                 怪物名稱用英文 ID：掠奪者 pillager、衛道士 vindicator、殭屍 zombie、骷髏 skeleton…
//   { fish: true }                                站在原地拿釣竿一直釣，直到任務結束。上一個 goto 要加 face 面向水面
//                                                 （往下看一點，浮標要落進水裡）；釣竿用完會私訊主人
//   { breed: true }                               站在原地餵夠得到的成年動物，一次餵同種兩隻，直到任務結束；餵過的 5 分鐘內不再餵，
//                                                 幼年的不餵。只繁殖特定動物：breed: ['cow']；距離預設 4 格，可加 radius: 4.5
//                                                 食物：牛／羊／山羊／哞菇 小麥，豬 胡蘿蔔／馬鈴薯／甜菜根，雞 種子，兔子 胡蘿蔔…
//                                                 path: [[x1, y, z1], [x2, y, z2]] 動物排成長排時用：先走到起點，沿路線直走來回，
//                                                 每 3 格停下來把左右夠得到的都餵一輪，走到底就掉頭（可寫多個點轉彎）
//   { take: ['fishing_rod'] }                     從附近告示牌寫著「擁有者 釣竿飼料區」的箱子（擁有者是 config 的 SIGN_OWNER）拿這些物品，有多少拿多少；
//                                                 任務結束後自動放回同一個箱子（用掉的就算了）。
//                                                 有耐久的東西（釣竿、劍、剪刀…）只還借的數量、耐久好的先還，任務中撿到的同種東西
//                                                 （例如釣上來的釣竿）留著存進地下倉庫；釣竿還之前，磨損一半以上的會兩把合成一把修好。
//                                                 換告示牌：sign: '飼料區'；直接指定箱子：chest: [x, y, z]；
//                                                 只拿幾個：count: 3（每種物品各拿這麼多）
//                                                 count: 'task' 照側邊欄任務還差多少拿（例如 0 / 256 就拿 256，扣掉身上已有的、補成整組；test 試跑時一律拿 256）
//                                                 per: 4 搭配 count: 'task'，任務每 1 個要用幾個（繁殖 24 隻 × 4 = 96，補成整組拿 128）
//                                                 有耐久的東西（釣竿、剪刀…）寫 count: 'task' 是照耐久算幾個（任務還差 32 次、釣竿 64 耐久 → 1 把＋1 把備用），不補成整組
//                                                 first: true 照清單順序只拿箱子裡有的第一種（沒寫 count 就拿 1 個）；
//                                                 optional: true 箱子裡沒有就不拿，任務照常進行。
//                                                 skipIfHave: true 身上已經有就不開箱，但結束後一樣把身上這些物品還進那個箱子。
//                                                 via: '/warp 某處' 要開箱時才先傳送過去；搭配 skipIfHave，身上有就連傳送都省掉
//                                                 歸還在抽獎發完之後；人不在箱子附近時，會先用 take 前面最後一個 cmd 傳送回去再放
//                                                 箱子裡沒有或不夠：倉儲清單有這種物品就去地下倉儲補（不夠只補差的），
//                                                 沒有但材料倉庫都有就拿材料自己做（例如釣竿），補好傳送回來；清單沒有的不去。
//                                                 fromStorage: false 不去倉庫；craft: 0 只拿現成的不自己做
//
// 小技巧：自己站到要讓 BOT 站的格子、面向要看的方向，私訊 BOT「here」，
//        小黑窗會印出一行 goto 設定可以直接貼進來（BOT 要看得到你）。

// 自己的基地和傳送點寫在 config.local.js（WARP_BASE_COMMAND、TASK_PLACES），這裡用名字代替，分享給別人也不用改這個檔
const config = require('./config');
const BASE = config.WARP_BASE_COMMAND; // 回基地（裝備區、合成）
const PLACES = config.TASK_PLACES || {};
// 挖方塊的地方：HIRO_QQX 開放給所有玩家的公共傳送點，旁邊有刷石機，站著就會算破壞方塊次數（誰來都一樣，不用另外設定）
const DIG_AREA = '/warp HIRO_QQX_3';
// 用到自己傳送點的任務：config.local.js 沒填這個地點，就改成直接 /qskip 跳過（免得整份 tasks.js 讀不進來）
const ifPlace = (place, rule) => (place ? rule : { match: rule.match, skip: true });

// 狩獵任務開頭：身上已經有劍就直接去打；沒有才傳送到裝備區拿一把最好的劍（裝備區也沒有就空手打）。
// 抽獎發完後，身上的劍會自動傳送回裝備區歸還（包括本來就帶在身上的）
const TAKE_SWORD = [
    {
        take: ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword'],
        sign: '裝備區', via: BASE, first: true, optional: true, skipIfHave: true
    }
];

module.exports = [
    // ===== 一般任務 =====
    {
        match: '合成物品時消耗 銅製物品',
        steps: [
            { cmd: '/warp MikeDaGiGi_4', wait: 5 }
        ]
    },
    {
        match: '合成物品時消耗 鐵製物品',
        steps: [
            { cmd: '/warp MikeDaGiGi_4', wait: 5 }
        ]
    },
    {
        match: '收集掉落物 鐵魔像',
        steps: [
            { cmd: '/warp jerry_lu_8', wait: 5 },
            { stay: [-271, 135, -652], face: [0, 16.9] }  // 站在這格不動，直到任務完成
        ]
    },
    {
        match: '合成物品時消耗 金製物品',
        steps: [
            { cmd: '/warp MikeDaGiGi_4', wait: 5 }
        ]
    },
    {
        match: '合成物品時消耗 石英製物品',
        steps: [
            { cmd: '/warp MikeDaGiGi_4', wait: 5 }
        ]
    },
    {
        // 紅石粉合成紅石方塊、再拆回紅石粉，一直循環刷進度（紅石粉不會用掉）
        match: '合成物品時消耗 紅石粉',
        steps: [
            // 切到 37 分流 → /homes craft 到合成區 → 從告示牌有「紅石」的箱子拿 9 組紅石粉 → 點合成區工作台合成 1 組紅石方塊
            // → 背包拆回 9 組紅石粉 → 重複到任務完成；抽獎發完紅石粉放回紅石箱子。
            // 紅石粉不夠：去地下倉儲拿再回來；倉儲也沒有就寫一筆卡住記錄、/qskip 跳過
            { craftCycle: 'redstone_block', from: 'redstone', sign: '紅石', stacks: 9, shard: 37, station: '/homes craft' }
        ]
    },
    {
        match: '破壞 玄武岩',
        steps: [
            { cmd: '/warp Renwei123_4', wait: 5 },
            { goto: [-8589, 100, 2230], face: [90, 9.8] },
            { goto: [-8624, 100, 2228], face: [92.8, 12.7] },
            { goto: [-8623, 100, 2218], face: [-90, 32.3] }
        ]
    },
    {
        match: '合成物品時消耗 玄武岩',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },
            { cmd: '/warp Renwei123_4', wait: 5 },
            { goto: [-8589, 100, 2230], face: [90, 9.8] },
            { goto: [-8624, 100, 2228], face: [92.8, 12.7] },
            { goto: [-8623, 100, 2218], face: [-90, 32.3] },
            { stay: [-8617, 100, 2218], face: [-87.2, 50.6] },  // 站在這格不動，被推開會踏回來
            // 撿材料撿到背包全滿，再 /warp 回基地合成，合成完 /back 回來繼續撿，直到任務結束
            { craft: 'polished_basalt', whenFull: true, away: BASE, back: '/back' }
        ]
    },
    {
        match: '破壞 鵝卵石',
        steps: [
            { cmd: DIG_AREA, wait: 5 }
        ]
    },
    {
        match: '破壞 石頭',
        steps: [
            { cmd: '/warp Renwei123_4', wait: 5 },
            { goto: [-8628, 100, 2221], face: [128, 19.7] }
        ]
    },
    /*
    {
        match: '合成物品時消耗 鵝卵石',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },
            { take: ['crafting_table'], sign: '裝備區', via: BASE, first: true, skipIfHave: true },
            { cmd: PLACES.animalArea, wait: 5 },
            // 從告示牌寫「擁有者／鵝卵石」的箱子，照任務還差多少拿鵝卵石（補成整組，多的結束後還回去）
            { take: ['cobblestone'], sign: '鵝卵石', count: 'task' },
            { craft: 'furnace' }  // 原地合成熔爐，直到任務結束
        ]
    },
    */
    ifPlace(PLACES.cobbleHome, {
        match: '合成物品時消耗 鵝卵石',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },
            // 熔爐要 3×3 合成：先去裝備區借工作台（身上有就不拿），手拿工作台 Shift + 左鍵就能原地合成，抽獎發完自動還回去
            { take: ['crafting_table'], sign: '裝備區', via: BASE, first: true, skipIfHave: true },
            { cmd: '/warp Renwei123_4', wait: 5 },
            { cmd: PLACES.cobbleHome, wait: 5 },
            // 撿鵝卵石撿到背包全滿，再 /back 離開出料口（回到上一個位置）合成熔爐，合成完 /back 回來繼續撿，直到任務結束
            { craft: 'furnace', whenFull: true, away: BASE }
        ]
    }),
    {
        match: '破壞 任何方塊',
        steps: [
            { cmd: DIG_AREA, wait: 5 }
        ]
    },
    {
        match: '破壞 終界石',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },                       // 先回基地存掉雜物
            { cmd: '/warp DragonTaki_2', wait: 5 },
            { cmd: '/rtp', wait: 10 },             // 隨機傳送到外島
            { dig: ['end_stone'], radius: 16, maxDepth: 1, rtp: true }  // 只挖地表那層，不挖腳下
        ]
    },
    {
        match: '合成物品時消耗 終界石',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },
            { cmd: '/warp DragonTaki_2', wait: 5 },
            { cmd: '/rtp', wait: 10 },
            { dig: ['end_stone'], radius: 16, maxDepth: 1, craft: 'end_stone_bricks', rtp: true }  // 每湊滿 4 個就合成終界石磚
        ]
    },
    {
        match: '破壞 泥土',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },                       // 先回基地存掉雜物
            { cmd: DIG_AREA, wait: 5 },
            { cmd: '/rtp', wait: 10 },             // 隨機傳送
            { dig: ['dirt'], radius: 16, maxDepth: 3, rtp: true }
        ]
    },
    {
        match: '破壞 地獄石',
        storeAfter: true,  // 任務完成、抽獎發完才回基地存倉
        steps: [
            { store: true },                       // 先回基地存掉雜物
            { cmd: '/warp Alex_CHICHON', wait: 5 },
            { cmd: '/rtp', wait: 10 },             // 隨機傳送
            { dig: ['netherrack'], radius: 16, maxDepth: 1, rtp: true }
        ]
    },
    {
        match: '擊殺 凋零骷髏',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_2', wait: 5 },
            { goto: [-960, 17, 322] },
            { attack: ['wither_skeleton'] }
        ]
    },
    {
        match: '收集掉落物 凋零骷髏',
        steps: [
            { cmd: '/warp MungBeanCake_2', wait: 5 }
        ]
    },
    { match: '擊殺 殭屍化豬布林', skip: true },
    {
        match: '收集掉落物 殭屍化豬布林',
        steps: [
            { cmd: '/warp MungBeanCake_3', wait: 5 },
            { goto: [-3421, 3, 1340], face: [47.8, 68.9] }
        ]
    },
    {
        match: '給予豬布林 金錠',
        steps: [
            { cmd: '/warp MungBeanCake_3', wait: 5 },
            { goto: [-3418, 6, 1349], face: [0, 11.3] },
            { stay: [-3433, 6, 1349], face: [90, 9.8] }
        ]
    },
    { match: '擊殺 地獄幽靈', skip: true },
    {
        match: '收集掉落物 地獄幽靈',
        steps: [
            { cmd: '/warp JKLoveJK_22', wait: 5 }
        ]
    },
    {
        match: '擊殺 殭屍',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['zombie'] }
        ]
    },
    {
        match: '收集掉落物 殭屍',
        steps: [
            { cmd: '/warp timcheung', wait: 5 }
        ]
    },
    {
        match: '擊殺 苦力怕',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['creeper'] }
        ]
    },
    {
        match: '收集掉落物 苦力怕',
        steps: [
            { cmd: '/warp jerry_lu_7', wait: 5 }
        ]
    },
    {
        match: '擊殺 骷髏',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['skeleton'] }
        ]
    },
    {
        match: '收集掉落物 骷髏',
        steps: [
            { cmd: '/warp jerry_lu_7', wait: 5 }
        ]
    },
    {
        match: '擊殺 蜘蛛',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['spider'] }
        ]
    },
    {
        match: '收集掉落物 蜘蛛',
        steps: [
            { cmd: '/warp jerry_lu_7', wait: 5 }
        ]
    },
    {
        match: '收集掉落物 洞穴蜘蛛',
        steps: [
            { cmd: '/warp jerry_lu_7', wait: 5 }
        ]
    },
    {
        match: '掠奪者',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['pillager'] }
        ]
    },
    {
        match: '屍殼',
        steps: [
            ...TAKE_SWORD,
            { cmd: '/warp MungBeanCake_42', wait: 5 },
            { goto: [770, -63, 7391] },
            { attack: ['husk'] }
        ]
    },
    { match: '擊殺 終界使者', skip: true },
    {
        match: '收集掉落物 終界使者',
        steps: [
            { cmd: '/warp DragonTaki_7', wait: 5 }
        ]
    },
    { match: '擊殺 豬布獸', skip: true },
    {
        match: '收集掉落物 豬布獸',
        steps: [
            { cmd: '/warp 4itz16kk_28', wait: 5 }
        ]
    },
    { match: '擊殺 史萊姆', skip: true },
    {
        match: '收集掉落物 史萊姆',
        steps: [
            { cmd: '/warp JKLoveJK_24', wait: 5 }
        ]
    },
    {
        // 目標：成熟收穫 歌萊花、歌萊果
        match: ['成熟收穫', '歌萊'],
        steps: [
            { cmd: '/warp MikeDaGiGi_6', wait: 5 },
            // 歌萊株（採下掉歌萊果）＋已成熟、不再長的歌萊花（age 5）；
            // 公共農田不准採根部，長在終界石上的那一格跳過
            { harvest: ['chorus_plant', 'chorus_flower'], radius: 20, mature: true, notOn: ['end_stone'] }
        ]
    },
    {
        // 傳送到定點，從旁邊的公共箱子一次拿任務需要的骨粉（開箱跳出規章畫面會自動點同意），
        // 站在定點催熟甜莓叢直到任務結束；長滿的甜莓叢右鍵會採收，採完又能繼續催熟。剩下的骨粉結束後還回箱子
        match: '骨粉催熟 任何方塊',
        storeAfter: true,
        steps: [
            { cmd: '/warp MungBeanCake_40', wait: 5 },
            { goto: [-3607, 76, 2334] },
            { take: ['bone_meal'], chest: [-3606, 76, 2332], count: 'task' },
            { bonemeal: ['sweet_berry_bush'] }
        ]
    },
    {
        match: '成熟收穫 馬鈴薯',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { stay: [7737, 95, -2537], face: [2.8, 18.3] },
            { harvest: ['potatoes'], fixed: true }  // 定點採集：不走動、不管成熟，被擋下也很快再試
        ]
    },
    {
        match: '成熟收穫 蒼白垂絲',
        steps: [
            // 蒼白垂絲要剪刀剪才會掉落（BOT 是 1.20.4，看到的名稱是 hanging_roots）：先去裝備區拿剪刀（身上有就不拿）
            { take: ['shears'], sign: '裝備區', via: BASE, first: true, skipIfHave: true },
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7745, 95, -2547], face: [178.6, -2.8] },
            { harvest: ['hanging_roots'], fixed: true, tool: 'shears' }  // 定點採集，固定拿剪刀剪
        ]
    },
    {
        match: '成熟收穫 垂泣藤',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7729, 95, -2548], face: [178.6, -2.8] },
            { harvest: ['weeping_vines_plant'], fixed: true }  // 定點採集：不走動、不管成熟，被擋下也很快再試
        ]
    },
    {
        match: '成熟收穫 扭曲藤',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7733, 96, -2548], face: [178.6, -2.8] },
            { harvest: ['twisting_vines_plant'], fixed: true }  // 定點採集：不走動、不管成熟，被擋下也很快再試
        ]
    },
    {
        match: '成熟收穫 西瓜',
        steps: [
            { cmd: '/warp jerry_lu_10', wait: 5 }
        ]
    },
    {
        match: '成熟收穫 扭曲蕈菇',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7755, 95, -2546], face: [-92.8, 32.3] },
            { stay: [7758, 95, -2540] }
        ]
    },
    {
        match: '成熟收穫 扭曲蕈根',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7755, 95, -2546], face: [-92.8, 32.3] },
            { stay: [7758, 95, -2540] }
        ]
    },
    {
        match: '成熟收穫 緋紅蕈菇',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7755, 95, -2546], face: [-92.8, 32.3] },
            { stay: [7758, 95, -2545] }
        ]
    },
    {
        match: '成熟收穫 緋紅蕈根',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7755, 95, -2546], face: [-92.8, 32.3] },
            { stay: [7758, 95, -2545] }
        ]
    },
    { match: '地獄疙瘩塊', skip: true },
    {
        match: '成熟收穫 地獄疙瘩',
        steps: [
            { cmd: '/warp jyhsu', wait: 5 },
            { goto: [1911, 84, -246] },
            { goto: [1912, 94, -265] },
            { goto: [1945, 109, -265] },
            { goto: [1944, 124, -235] },
            // 傳送點為中心、半徑 20 格內，只採長滿的（age 3）地獄疙瘩，夠不到就走過去
            { harvest: ['nether_wart'], radius: 20, mature: true }
        ]
    },
    {
        match: '成熟收穫 可可豆',
        steps: [
            { cmd: '/warp jyhsu', wait: 5 },
            { goto: [1911, 84, -246] },
            { goto: [1912, 94, -265] },
            { goto: [1945, 109, -265] },
            { goto: [1944, 119, -242] },
            // 傳送點為中心、半徑 20 格內，只採長滿的（age 3）地獄疙瘩，夠不到就走過去
            { harvest: ['cocoa'], radius: 20, mature: true }
        ]
    },
    {
        match: '成熟收穫 螢光莓',
        storeAfter: true,
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7745, 95, -2538], face: [-1.4, 4.2] },
            { harvest: ['cave_vines', 'cave_vines_plant'], fixed: true, rightClick: true }  // 右鍵採有果實的螢光莓藤，藤蔓留著再長
        ]
    },
    {
        match: '成熟收穫 甜莓',
        storeAfter: true,
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7753, 95, -2537], face: [-1.4, 4.2] },
            { harvest: ['sweet_berry_bush'], fixed: true, rightClick: true }  // 右鍵採有果實的甜莓叢，莓叢留著再長
        ]
    },
    {
        match: '成熟收穫 甜菜根',
        storeAfter: true,
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7729, 95, -2537], face: [-1.4, 4.2] },
            { harvest: ['beetroots'], fixed: true }
        ]
    },
    {
        match: '成熟收穫 小麥',
        steps: [
            { cmd: '/warp jyhsu', wait: 5 },
            { goto: [1912, 80, -237] },
            { goto: [1923, 79, -245], face: [-123.7, 25.3] },
            // 傳送點為中心、半徑 20 格內，只採長滿的（age 3）地獄疙瘩，夠不到就走過去
            { harvest: ['wheat'], radius: 20, mature: true }
        ]
    },
    {
        match: '成熟收穫 胡蘿蔔',
        steps: [
            { cmd: '/warp jyhsu', wait: 5 },
            { goto: [1912, 89, -254] },
            // 傳送點為中心、半徑 20 格內，只採長滿的（age 3）地獄疙瘩，夠不到就走過去
            { harvest: ['carrots'], radius: 20, mature: true }
        ]
    },
    {
        match: '成熟收穫 甘蔗',
        steps: [
            { cmd: '/warp YYY978_14', wait: 5 }
        ]
    },
    /*
    {
        match: '成熟收穫 樹脂團',  // 效率差，後續有裝備再考慮
        steps: [
            { cmd: '/warp asdsgogo_8', wait: 5 }
        ]
    },
    */
   {
        match: '成熟收穫 海帶',
        steps: [
            { cmd: '/warp MungBeanCake_40', wait: 5 },
            { goto: [-3609, 76, 2342], face: [92.8, -1.4] },
            // 傳送點為中心、半徑 20 格內，只採長滿的（age 3）地獄疙瘩，夠不到就走過去
            { harvest: ['kelp_plant'], fixed: true }
        ]
    },
    {
        match: '成熟收穫 藤蔓',
        steps: [
            // 藤蔓要剪刀剪才會掉落：先去裝備區拿剪刀（身上有就不拿），抽獎發完自動還回去
            { take: ['shears'], sign: '裝備區', via: BASE, first: true, skipIfHave: true },
            { cmd: '/warp Brianch_3', wait: 5 },
            { goto: [7061, 63, -845], face: [-180, 15.5] },
            { goto: [7062, 63, -852], face: [-180, 23.9] },
            { goto: [7065, 63, -852], face: [178.6, 25.3] },
            { goto: [7065, 63, -860], face: [178.6, 25.3] },
            // 傳送點為中心、半徑 20 格內採藤蔓，夠不到就走過去；固定拿剪刀剪
            { harvest: ['vine'], radius: 20, tool: 'shears' }
        ]
    },
    {
        match: '成熟收穫 南瓜',
        steps: [
            { cmd: '/warp charliehk122', wait: 5 },
            { stay: [3775, 55, -1341], face: [1.4, 16.9] }  // 站在這格不動，直到任務完成
        ]
    },
    {
        match: '成熟收穫 竹子',
        steps: [
            { cmd: '/warp charliehk122', wait: 5 },
            { stay: [3774, 55, -1316], face: [0, 16.9] }  // 站在這格不動，直到任務完成
        ]
    },
    {
        match: '成熟收穫 仙人掌',
        steps: [
            { cmd: '/warp charliehk122', wait: 5 },
            { goto: [3775, 55, -1347], face: [-180, 0] },
            { stay: [3775, 55, -1317], face: [-2.8, 5.6] }  // 站在這格不動，直到任務完成
        ]
    },
    {
        match: '成熟收穫 任何農作物',
        steps: [
            { cmd: '/warp yuan_1217', wait: 5 },
            { goto: [7734, 95, -2539], face: [-88.6, 18.3] },
            { stay: [7758, 95, -2540], face: [-91.4, 16.9] }  // 站在這格不動，直到任務完成
        ]
    },
    {
        match: '剪刀採集 綿羊',
        steps: [
            { cmd: '/warp ILSinon_2', wait: 5 }
        ]
    },
    // 釣魚、繁殖共用 TASK_PLACES.animalArea 的傳送點與「擁有者 釣竿飼料區」箱子；傳送後原地不動
    ifPlace(PLACES.animalArea, {
        match: '釣',               // 側邊欄寫「釣魚」或「釣起」都吃得到
        storeAfter: true,          // 釣到的雜物回基地存倉（釣竿已先放回箱子）
        steps: [
            { cmd: PLACES.animalArea, wait: 5 },
            { take: ['fishing_rod'], count: 'task', skipIfHave: true },  // 身上沒釣竿才開箱拿，照任務還差幾次算幾把（一把 64 耐久＋1 把備用，32 次就拿 2 把；耐久總計不夠多拿，箱子裡磨損的順便拿出來合成修好；途中全壞了回來重拿、從頭開始）；結束後還借的數量（耐久好的先還，磨損的先合成修好），釣上來多的存進地下倉庫
            { cmd: '/warp Gardnc', wait: 5 },
            { goto: [2720, 69, 8231], face: [88.6, 23.9] },
            { fish: true }              // 沒寫 face：自動找附近的水面拋竿
        ]
    }),
    ifPlace(PLACES.animalArea, {
        match: '繁殖',
        steps: [
            { cmd: PLACES.animalArea, wait: 5 },
            // 羊吃小麥：一胎餵 2 個，失敗（冷卻中、到上限）也會吃掉，所以每隻算 4 個；24 隻拿 128 個
            // 身上已經夠就不開箱，結束後剩的放回箱子
            { take: ['wheat'], count: 'task', per: 4 },
            { breed: ['sheep'], path: [[-2001, 36, 4562], [-2001, 36, 4591]] }
        ]
    }),

    // ===== 教學任務：原地待著 =====
    { match: '宣告領地', idle: true },
    { match: '放置 儲物箱', idle: true },

    // ===== 不划算，直接跳過 =====
    { match: '黑石', skip: true },
    { match: '靈魂土', skip: true },
    { match: '靈魂砂', skip: true },
    { match: '挖取 青金石', skip: true },
    { match: '蕈光體', skip: true },
    { match: '流浪商人', skip: true },
    { match: '烈焰使者', skip: true },
    { match: '海鞘', skip: true },
    { match: '釀造', skip: true },
    { match: '破壞 任何冰', skip: true },

    // 沒設定的新任務等 20 分鐘沒加規則，BOT 會自動在下一行插入 skip 規則（標註「自動加入」與時間）；
    // 想改成真正去做，就把那條改成 steps 並移到上面。下面這行標記不要改，BOT 靠它找位置
    // ===== 待新增 =====
    { match: '破壞 沙', skip: true }, // 自動加入：2026/12/23 04:20:42
    { match: '收集掉落物 深海守衛', skip: true }, // 自動加入：2026/12/20 15:52:46
    { match: '破壞 礫石', skip: true }, // 自動加入：2026/12/20 13:46:07
    { match: '合成物品時消耗 沙、沙製物品', skip: true }, // 自動加入：2026/12/20 02:12:42
    { match: '破壞 深板岩', skip: true }, // 自動加入：2026/12/19 06:16:48
    { match: '破壞 黏土', skip: true }, // 自動加入：2026/12/19 04:35:33
    { match: '成熟收穫 扭曲疙瘩塊', skip: true }, // 自動加入：2026/12/18 03:42:59
    { match: '成熟收穫 棕色蘑菇方塊', skip: true }, // 自動加入：2026/12/18 01:45:43
    { match: '破壞 任何木頭', skip: true }, // 自動加入：2026/12/15 05:43:40
    
    { match: '樹脂團', skip: true },
    { match: '界伏蚌', skip: true },
    { match: '染料', skip: true },
    { match: '紅色蘑菇方塊', skip: true },
    { match: '火藥球', skip: true },
    { match: '岩漿立方怪', skip: true }
];
