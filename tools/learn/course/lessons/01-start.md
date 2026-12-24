% 第 1 階段　起步：看懂地圖

# use | 先當一次使用者
> 啟動 BOT、用私訊指揮它、看懂小黑窗。 | 15

## 這隻 BOT 在做什麼
**一個用 Node.js 寫的 Minecraft 帳號，登入廢土伺服器後替你做兩種工作：挖泥土，或自動解每日任務。**

兩種工作**互斥**，同一時間只會做一種。

| 名詞 | 意思 |
|---|---|
| 主人 | 你的遊戲 ID（`config.local.js` 的 `MY_MASTER_ID`），只有主人的私訊會被當成指令 |
| 小黑窗 | 執行 BOT 的命令列視窗，所有紀錄都印在這裡 |
| 挖土模式 | 傳送到野外挖泥土，背包滿就回基地存倉、缺工具就補給 |
| 任務模式 | 讀右邊的側邊欄，自動接任務、照 `tasks.js` 做事、領獎、回家待命 |
| 側邊欄 | 遊戲畫面右側的計分板，廢土把任務、目標、綠寶石餘額都放在這裡 |

## 把 BOT 跑起來
雙擊專案根目錄的 `啟動BOT.bat`。它會檢查有沒有裝 Node.js，第一次會自動 `npm install`，然後執行 `node index.js`。

第一次登入會在小黑窗印出微軟登入的網址和代碼，照著做一次就好，之後會用快取。**關掉小黑窗 = BOT 下線。**

```code
file: 啟動BOT.bat
from: if not exist "node_modules\"
to: node index.js
note: `node_modules` 不存在才安裝套件。真正啟動的只有最後一行 `node index.js`。
```

## 用私訊指揮它
在遊戲裡私訊 BOT（例如 `/m HIRO_NAGA task`），一則一個指令：

| 指令 | 做什麼 |
|---|---|
| `go` | 開始挖土 |
| `stop` | 停止所有工作 |
| `storage` | 回基地存倉（挖土中存完繼續挖；任務中存完繼續任務；其他時候存完待命） |
| `throw` | 停止並丟出身上所有東西 |
| `task` | 開／關任務模式 |
| `board` | 把側邊欄每一行印到小黑窗 |
| `here` | 印出你現在站的位置與面向，可以直接貼進 `tasks.js` |
| `reload` | 重新讀取 `tasks.js`（平常存檔就會自動更新） |

不是指令的私訊，BOT 會回覆可用指令清單：

```code
file: src/commands/masterCommands.js
at: const HELP_TEXT
```

````task
啟動 BOT，等小黑窗出現「BOT 已經成功進入廢土伺服器」。然後依序私訊它：
1. `hello`（應該收到指令清單）
2. `board`（小黑窗應該印出側邊欄，每行前面是分數）
3. `task`，看小黑窗印出「任務模式啟動」，再私訊一次 `task` 關掉。
````

```quiz
q: BOT 正在挖土時，你私訊 task，會發生什麼？
- 挖土和任務同時進行
* 先停掉挖土，再進入任務模式
- 回覆「我已經在執行中了」
why: 兩種模式互斥。task 指令會先停掉挖土主循環，再啟動任務模式。
```

# map | 專案地圖
> 知道每一類程式放在哪個資料夾。 | 15

## 根目錄：你會手動改的東西
```
index.js        入口：建立 BOT、事件、斷線重連
config.js       共用的預設設定（大家一樣，進 git）
config.local.js 自己的設定：帳號、主人、基地、傳送點…（不進 git）
tasks.js        任務規則：遇到什麼任務做什麼
README.md       給新使用者的一頁上手說明（安裝、設定、遊戲裡要擺的箱子）
啟動BOT.bat     雙擊啟動
src/            程式本體（下面分四塊）
docs/           維護文件
tools/learn/    這個教學網站
```

**平常只需要改 `config.local.js` 和 `tasks.js`**，所以它們放在最外面。`config.js` 是大家共用的預設值，想改哪一項就在 `config.local.js` 寫同名的欄位蓋過去。

## src/ 的四塊
| 資料夾 | 放什麼 | 對應的工作 |
|---|---|---|
| `src/commands/` | 私訊指令的解析與處理 | 你和 BOT 溝通 |
| `src/mining/` | 挖土主循環（狀態機）、採礦、存倉、補給、告示牌箱子 | 挖土模式 |
| `src/task/` | 任務主迴圈、側邊欄解析、接任務、步驟、走位、採收、領獎 | 任務模式 |
| `src/core/` | 共用小工具：等待／逾時、背包判斷、側邊欄追蹤、文字轉換 | 兩種模式都用 |

測試檔（`*.test.js`）跟程式放在同一個資料夾，例如 [[src/task/taskInfo.test.js]] 測的就是 [[src/task/taskInfo.js]]。

```quiz
q: 你想加一種新的任務步驟「丟出指定物品」。主要會改哪個資料夾？
- src/mining/
* src/task/
- src/core/
why: 任務步驟由 src/task/steps.js 執行；如果「丟物品」的底層動作挖土模式也要用，才放到 src/core/。
```

```quiz
q: 伺服器換了回基地的傳送點，要改哪裡？
* config.local.js 的 WARP_BASE_COMMAND（任務回家、受傷撤退沒另外寫就跟著它）
- src/mining/fsm.js
- tasks.js
why: 每個人不一樣的值都集中在 config.local.js，程式和 tasks.js 只用名字（例如 tasks.js 的 BASE），不寫死。
```

## 設定檔長怎樣
```code
file: config.local.example.js
from: MY_MASTER_ID
to: SIGN_OWNER
note: 這是給新使用者的範本：複製成 `config.local.js` 再把「你的…」換掉。只要寫跟預設值不一樣的欄位，其他照 `config.js`。改了要**重開 BOT** 才會生效（只有 `tasks.js` 會自動更新）。
```

# js | 讀得懂的最少 JavaScript
> 專案裡反覆出現的五種寫法。 | 25

## require 與 module.exports
每個檔案是一個模組。檔案最後用 `module.exports` 決定「別人可以用什麼」，其他檔案用 `require('路徑')` 拿來用。路徑以 `./`（同資料夾）或 `../`（上一層）開頭。

```code
file: index.js
from: const config = require
to: const { chatToText }
note: `const { a, b } = require(...)` 是「只拿出 a 和 b」的寫法。`./src/...` 表示從 index.js 所在的資料夾往下找。
```

## async／await：等一件事做完
走路、挖方塊、傳送都要花時間。`async function` 裡面可以用 `await` 等某件事做完再往下。

```code
file: src/core/utils.js
at: const sleep
note: `sleep(1000)` 就是「等 1 秒」。專案裡很多 `await sleep(...)`、`await bot.dig(...)`。
```

## 逾時：別讓 BOT 永遠卡住
mineflayer 的 `goto`、`dig` 有時永遠不會結束（例如路被擋住）。專案統一用 `withTimeout` 包起來：

```code
file: src/core/utils.js
at: function withTimeout
note: 兩個 Promise 賽跑，誰先結束就用誰。**逾時只是不再等，原本的動作還在跑**，所以呼叫的地方都會再呼叫 `haltBot()` 停下來。
```

```code
file: src/core/utils.js
at: function haltBot
note: 註解說不要用 `pathfinder.stop()`：那只會設一個旗標，下一次 goto 會直接失敗。這是實際踩過的坑。
```

## 事件：bot.on
BOT 收到伺服器的東西時會「發出事件」，程式用 `bot.on('事件名', 函式)` 訂閱。

```code
file: index.js
from: bot.on('messagestr'
to: });
note: 每收到一則聊天訊息就執行一次：先印到小黑窗，再交給指令處理。
```

## 取消：generation 計數器
停止工作時，正在跑的 `async` 函式不會自己消失。專案用「世代編號」解決：開始時記下編號，停止時編號 +1，進行中的動作看到編號變了就自己結束。

```code
file: src/task/taskManager.js
at: function startTaskLoop
note: `isActive()` 會傳給所有任務函式，每做完一步就檢查一次。挖土模式的 `createActionContext()` 是同一個概念。
```

```quiz
q: 任務模式走路走到一半，你私訊 stop。走路的那個 async 函式怎麼知道要停？
- JavaScript 會自動中斷所有 async 函式
* stopTaskLoop 把 generation +1，函式下一次檢查 isActive() 時得到 false
- 函式會一直跑到走完才停
why: async 函式沒辦法從外面強制中斷，只能自己檢查。stopTaskLoop 也會呼叫 haltBot 讓腳先停下來。
```

# words | Mineflayer 名詞
> 程式裡常見的 bot.xxx 是什麼。 | 15

## 一張對照表
[Mineflayer](https://github.com/PrismarineJS/mineflayer) 是讓 Node.js 扮演 Minecraft 玩家的套件。

| 程式裡 | 白話 |
|---|---|
| `bot` | 這個 BOT 本身，所有動作都從它開始 |
| `bot.entity.position` | 腳的位置（小數座標，`floored()` 變成方塊座標） |
| `bot.blockAt(位置)` | 那一格是什麼方塊 |
| `bot.findBlocks({...})` | 在附近找某種方塊的位置 |
| `bot.registry` | 這個版本（1.20.4）所有方塊、物品的資料表 |
| `bot.pathfinder` | 尋路插件（mineflayer-pathfinder），`goto(目標)` 自動走過去 |
| `Movements` | 尋路的規則：能不能挖、能不能疊方塊往上、能不能開門 |
| `bot.dig(方塊)` | 挖掉一格 |
| `bot.chat(文字)` | 送出聊天或指令（`/warp …`、`/m 主人 …`） |
| `bot.inventory` | 背包 |
| `bot._client` | 底層連線，可以直接收送封包（側邊欄和接任務會用到） |

```quiz
q: 想知道 BOT 腳下那一格是什麼方塊，下列哪個寫法對？
* bot.blockAt(bot.entity.position.floored().offset(0, -1, 0))
- bot.findBlocks({ matching: 'floor' })
- bot.entity.block
why: 先把腳的位置取整數，再往下一格（y - 1）。accept.js 接任務時就是這樣找地板。
```
