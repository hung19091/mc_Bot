% 第 4 階段　任務模式

# sidebar | 讀懂右邊的側邊欄
> 為什麼要自己追蹤封包，以及怎麼組出每一行。 | 20

## 一個 mineflayer 的坑
mineflayer 本來就有 `bot.scoreboard.sidebar.items`，但在 1.20.4 **永遠是空的**：新版的分數封包少了 `action` 欄位，mineflayer 只在 `action === 0` 時才記錄。

所以專案自己監聽封包，記下每個分數：

```code
file: src/core/scoreboard.js
at: function installSidebarTracker
note: 三種封包：`scoreboard_objective`（計分板被刪）、`scoreboard_score`（新增／更新一行）、`reset_score`（1.20.3+ 移除一行）。
```

## 組出畫面上的每一行
側邊欄的每一行其實是「一個分數項目」，**分數越大排越上面**。文字可能放在三個地方：

```code
file: src/core/scoreboard.js
at: function entryText
```

```code
file: src/core/scoreboard.js
at: function readSidebar
note: 最後去掉 `§` 顏色碼。`board` 指令印出的就是這裡回傳的 lines。
```

```quiz
q: 如果把 installSidebarTracker(bot) 移到 spawn 事件裡才呼叫，會怎樣？
* 進服時伺服器一次送來的計分板已經錯過，要等它下次更新那一行才看得到
- 完全沒差
- BOT 無法登入
why: 伺服器在登入過程中就送出整份計分板，追蹤器要在那之前就開始聽。
```

# parse | 把側邊欄變成任務資訊
> status 六種狀態，以及規則怎麼配對。 | 20

## 解析
```code
file: src/task/taskInfo.js
at: function parseTaskSidebar
note: 每行先去掉開頭的符號（▲ 之類），再看是不是「任務」「目標:」「獎勵:」「綠寶石」開頭。進度 `0 / 128` 從目標行尾抓出來。
```

```code
file: src/task/taskInfo.js
at: const LINE_PREFIX_PATTERN
note: `\p{L}` 是任何文字、`\p{N}` 是任何數字，所以這行只會吃掉開頭的符號。刻意保留「/」，讓「/qskip 跳過任務剩餘5次」這行維持原樣，不會被當成任務行。
```

## 配對 tasks.js
```code
file: src/task/taskInfo.js
at: function findTaskRule
note: 比對「任務名稱＋目標名稱」，**去掉所有空白**再比。由上往下，第一個符合的就用。
```

```widget
sidebar
```

```quiz
q: tasks.js 裡「{ match: '玄武岩', skip: true }」排在「{ match: ['挖取', '玄武岩'], steps: [...] }」前面。遇到「挖取 玄武岩」的任務會怎樣？
* 被跳過：第一條就符合了
- 執行 steps：比較具體的優先
- 兩條都執行
why: findTaskRule 用 Array.find，只看順序不看具體程度。比較具體的規則要放上面。
```

```quiz
q: 側邊欄寫「目標: 成熟收穫 歌萊花、歌萊果 37 / 128」，match 寫 '成熟收穫歌萊花' 會符合嗎？
* 會，比對前兩邊都去掉空白
- 不會，中間少了空白
- 不會，要寫完整的「歌萊花、歌萊果」
why: removeSpaces 把空白全拿掉，所以「成熟收穫 歌萊花」和「成熟收穫歌萊花」一樣。
```

# rules | 寫 tasks.js
> 規則格式、步驟種類、存檔自動更新。 | 25

## 格式說明就寫在檔案開頭
```code
file: tasks.js
from: // 任務設定
to: //        小黑窗會印出一行
```

## 一條真實的規則
```code
file: tasks.js
from: match: ['成熟收穫', '歌萊']
to: notOn:
note: match 用陣列：兩段都要出現。先傳送，等 5 秒載入，再開始範圍採收。
```

## 存檔就生效，寫錯也不怕
`index.js` 啟動時讀一次 `tasks.js`，之後監看檔案。**存檔後自動重新讀取並檢查格式**；有錯就繼續用舊規則，私訊告訴你錯在哪。

```code
file: src/task/taskRules.js
at: function loadTaskRules
note: `delete require.cache[...]` 是重點：Node 預設同一個檔案只讀一次，要先從快取刪掉才會讀到新內容。
```

```code
file: src/task/taskRules.js
at: function validateTaskRules
note: 檢查的都是「跑到一半才會出錯」的事：缺 match、處理方式寫兩種、拼錯方塊名稱、goto 少一個數字。
```

```code
file: src/task/taskRules.js
at: function watchTaskRules
note: 監看的是**資料夾**而不是檔案：有些編輯器存檔是「寫新檔再改名」，直接監看檔案會在第一次存檔後失效。
```

```quiz
q: BOT 正在照舊規則採歌萊果，你把 radius 從 12 改成 8 並存檔。會怎樣？
- 立刻用半徑 8 重新開始採
* 這一輪繼續用 12；下一個任務才用新規則。要馬上生效就私訊 task 關掉再開
- BOT 停止並報錯
why: 正在跑的步驟不打斷，規則只在 handleActiveTask 開頭查一次。
```

````task
練習一次「寫錯也不怕」（**看完還原**）：
1. BOT 開著的時候，在 `tasks.js` 最後一條規則後面故意刪掉一個逗號或括號，存檔。
2. 看小黑窗：應該出現「tasks.js 有錯，繼續用舊規則」和錯誤的行號，遊戲裡也會收到私訊。
3. 改回來存檔，應該看到「已重新讀取 tasks.js」。
````

# loop | 任務主迴圈：接、做、領、回家
> 一個任務從頭到尾經過哪些檔案。 | 30

## 先看全貌
```widget
taskflow
```

## 主迴圈
```code
file: src/task/taskManager.js
at: async function runLoop
note: 每 5 秒讀一次側邊欄，依 status 分流。同一種「等待中」只印一次，免得洗版。
```

## 接任務：蹲下左鍵點地板
```code
file: src/task/accept.js
at: async function clickFloor
note: 左鍵 = 送出「開始挖」再立刻「取消挖」，地板不會真的被挖掉。手上要空手，或拿泥土這類沒有右鍵功能的方塊（拿工作台會打開介面）。
```

## 做任務
```code
file: src/task/taskManager.js
at: async function handleActiveTask
note: 步驟失敗時：停掉採收、關掉視窗、私訊一次、等 1 分鐘重來。`notices.once` 讓同一件事只私訊一次。
```

```code
file: src/task/steps.js
at: async function runStepList
note: farm／harvest 只是「啟動背景採收」就往下走，不會等它結束；什麼時候停由主迴圈看進度決定。
```

## 卡住 20 分鐘就跳過
步驟一直失敗、合成一直不成功、走不到定點、一直打卻打不死……BOT 會一直重試，沒人看著就空轉好幾個小時。任務模式另外每 30 秒看一次側邊欄：同一個任務的進度 **20 分鐘都沒動**，就中斷這次嘗試、把借來的東西還回去、送 `/qskip` 跳過，並私訊主人卡在哪個任務、進度停在多少、小黑窗最近的警告。

斷線重連後任務模式會重開，但計時不會歸零：同一個任務、同一個進度接著算（實測：打屍殼卡在 16 / 64，中途斷線一次，重連後又從 0 算，多空轉了 15 分鐘）。斷線很久的那段空檔不算進去。

```code
file: src/task/taskManager.js
at: function createStuckTracker
note: 進度一變、或換了任務就重新計時；同一段卡住只回報一次。tracker 放在模組層（stuckTracker），斷線重連不會歸零；超過 2 分鐘沒更新的空檔不算。設定 `skip` 或 `idle` 的任務不算。跳不掉（次數用完）就回家待命，那個任務換掉之前不再重跑步驟（私訊 task 兩次可以重新開始）。時間在 `TASK_CONFIG.stuckMs`。
```

判定卡住的當下（停下工作之前）會另外存一份現場記錄到 `logs/卡住/日期_時間_任務.txt`：任務與進度、BOT 位置、手上拿什麼、血量、身上物品、附近 16 格內的生物（距離、血量）、這條規則的步驟，以及小黑窗最近 300 行。不用在一整天的記錄檔裡翻。

```code
file: src/task/taskManager.js
at: function writeStuckLog
```

```code
file: src/core/logFile.js
at: function writeEventLog
```

## 領獎與回報
任務完成後，伺服器會先發本金，再跑抽獎發加碼。BOT 等「餘額和抽獎訊息都安靜下來」才算發完：

```code
file: src/task/payout.js
at: async function waitForPayout
```

```code
file: src/task/payout.js
at: function describeResult
note: 收入 = 發完獎的餘額 − 進度還沒滿時最後看到的餘額。收入比本金多，多出來的就是加碼。
```

```widget
payout
```

```quiz
q: 為什麼「任務前餘額」不用進度滿的那一刻讀到的值？
* 本金可能和進度滿同時入帳，那時讀到的已經包含本金
- 進度滿的時候側邊欄會消失
- 綠寶石只在任務開始時更新
why: waitForTaskEnd 回傳 baselineEmeralds：進度還沒滿時最後看到的餘額。
```

## 共用設定
```code
file: src/task/shared.js
at: const TASK_CONFIG
note: 任務模式所有等待時間都在這裡。想讓 BOT 接不到任務時多等一點，改 `acceptRetryCooldownMs`。
```

```code
file: src/task/shared.js
at: function createNotices
```
