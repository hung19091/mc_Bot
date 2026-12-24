% 第 6 階段　程式設計：看懂這些程式是怎麼寫的

# wait | 把「等」寫清楚
> 事件變成可以 await 的東西、輪詢、finally 收尾，以及等待時世界會變。 | 25

## 把事件變成可以 await 的東西
第 1 階段學過兩種寫法：`bot.on` 訂閱事件、`await` 等一件事做完。很多時候要把兩個接起來：「送出一個動作，然後**等某個事件發生**」。例如隨身工作台：揮手之後，要等伺服器送來 `windowOpen` 事件才知道視窗開了。

做法是自己建一個 `Promise`。`new Promise((resolve) => ...)` 裡面拿到一個 `resolve` 函式，**呼叫它，等這個 Promise 的人就會醒來**，拿到你傳給 `resolve` 的值。

```code
file: src/task/portableTable.js
from: const opened = new Promise
to: bot.setControlState('sneak', true);
note: 兩條路都會呼叫 `resolve`：視窗開了就給視窗，3 秒還沒開就給 `null`。逾時那條還會 `removeListener`，不然這個監聽器會一直掛著，下次有視窗打開時被誤觸。`bot.once` 跟 `bot.on` 的差別是觸發一次就自動拿掉。
```

**先建好 Promise、再揮手**，順序不能反：如果先揮手，視窗可能在你開始監聽之前就開了，事件就漏掉了。

## 輪詢：每隔一下看一次
不是每件事都有事件可以等。例如「背包裡的東西真的變了沒」，伺服器不會特別通知，只能每隔一下看一次，這叫**輪詢**。

```code
file: src/core/utils.js
at: async function waitForCondition
note: `check` 是一個函式，每 100ms 呼叫一次；回傳 true 就結束。三個出口：條件成立回 true、時間到回 false、被取消回 false。呼叫的人用回傳值決定接下來怎麼辦，不會丟錯。
```

| 用哪種 | 適合 | 例子 |
|---|---|---|
| 等事件 | 伺服器會主動通知 | 視窗打開、收到聊天、血量變了 |
| 輪詢 | 沒有通知，只能自己看 | 開箱後背包真的變了沒、側邊欄進度 |

## finally：不管成功失敗都要收尾
隨身工作台要先蹲下再揮手。如果中間出錯，BOT 就會一直蹲著。`try { ... } finally { ... }` 的 `finally` **不管 try 裡面成功、`return` 還是丟錯，都一定會執行**。

```code
file: src/task/portableTable.js
from: } finally {
to: await bot.look(yaw, pitch, true);
note: 站起來、轉回原本的方向，放在 finally 裡。前面 try 裡有好幾個 `return null`（沒開到視窗、開錯視窗），每一個都會經過這裡。
```

`withTimeout` 的最後一行 `.finally(() => clearTimeout(timer))` 是同一個道理：不管誰贏，計時器都要清掉。

## 等待的時候，世界會變
`await` 那一行在等的時候，**其他程式會繼續跑**：主人可能下了 stop、另一個工作可能開始了。等完回來，之前讀到的東西可能已經不對了。

自動合成就踩過這個坑。原本每一輪都寫 `state.job.made += ...`，但主人按 stop 時 `stopMake` 會把 `state.job` 設成 `null`；合成那邊 `await` 回來一讀，就變成「讀 null 的 made」，程式出錯中斷。

```code
file: src/make/makeItem.js
at: function stopMake
note: 停止時把共用的 `state.job` 清掉，這本身沒錯。錯的是另一邊在等完之後還去讀共用的 `state.job`。
```

修法是開始時把這次的工作存進**自己的變數** `const job = { recipe, count, made: 0 }`，之後只動 `job`，不再讀 `state.job`。再搭配每次 `await` 回來先檢查 `isActive()`：

```code
file: src/make/makeItem.js
from: if (lastRecipe) await returnMaterials
to: if (!isActive()) return;
note: 放材料要開箱子，會等好幾秒。等完先問「我還是現在這個工作嗎？」，不是就安靜離開，不要回報「做好了」，也不要動到新的工作。
```

```quiz
q: 一個 async 函式寫了 `const n = countOf(bot, 'stone'); await sleep(5000); bot.chat('身上有 ' + n + ' 個石頭');`。等的 5 秒內 BOT 撿到 10 個石頭，會發生什麼？
- 會說出最新的數量，因為 n 會自動更新
* 會說出 5 秒前的數量：n 是等之前讀的，之後不會變
- 程式會出錯，因為背包在等待時變了
why: 變數存的是讀的那一刻的值。等待之後要用最新的狀態，就要在 await 之後重新讀一次。這跟 state.job 的坑是同一件事：等完回來，先想清楚手上的資料是不是還對。
```

```task
打開 [[src/make/makeItem.js]]，搜尋 `isActive()`。挑三個地方，看它前面是哪一個 `await`（等什麼），用自己的話在筆記欄寫：「如果等的時候主人按了 stop，沒有這行檢查會怎樣？」
```

# module | 模組：程式碼怎麼分檔、怎麼共用
> 一個檔案只有一份、存檔自動更新的原理、.js 和 .mjs、設定怎麼合併。 | 20

## 一個檔案只有一份
`require` 同一個檔案很多次，**拿到的都是同一份**：檔案只會執行一次，之後 `require` 都直接給第一次的結果。所以寫在檔案最外層的變數，就是整個程式共用的狀態。

```code
file: src/make/makeItem.js
from: const state = { running
to: const deps = { craftAll, getLastCraftFailure };
note: `state` 記著「現在有沒有在合成、做到第幾個」。masterCommands.js 和 index.js 都 require 這個檔案，看到的是同一個 state，所以在一邊 stop，另一邊立刻知道。
```

這也是同時開兩個 BOT 要開**兩個程式**的原因（第 2 階段的「同時開兩個 BOT」）：挖土、任務、合成的 state 每個程式只有一份，兩個 BOT 放在同一個程式裡就會共用，互相打架。

## require 會記住：存檔自動更新怎麼做到
既然 `require` 只執行一次，改了 tasks.js 再 `require` 一次，拿到的還是舊的。要讀新的，就得先把記住的那份刪掉。

```code
file: src/task/taskRules.js
at: function loadTaskRules
note: `require.cache` 是記住的那些檔案，`delete` 掉再 `require` 就會重新讀檔。讀失敗（語法錯誤）也要刪，不然下次讀到的是半成品。讀到的規則先檢查，**有錯就不換掉現在用的規則**，BOT 照舊跑。
```

## 兩種模組：.js 和 .mjs
專案裡有兩種寫法，不能混用語法：

| | CommonJS（`.js`） | ES Module（`.mjs`） |
|---|---|---|
| 拿別人的東西 | `const x = require('./a')` | `import x from './a.mjs'` |
| 給別人用 | `module.exports = { ... }` | `export function ...` |
| 用在哪 | BOT 本體（src/、index.js） | 控制台、教學網站（tools/） |

BOT 本體一開始就用 CommonJS，mineflayer 的範例也是；tools/ 是後來寫的，用比較新的 ES Module。Node 22 之後 CommonJS 也能直接 `require` 一個 `.mjs`（裡面不能用最外層的 `await`），合成任意物品要讀遊戲中文名稱時就用了這招，直接共用控制台那份程式：

```code
file: src/core/itemNames.js
at: function itemNames
note: 第一次用到才讀（之後存在 `cache`），讀不到遊戲檔就給空的表，只認英文 ID。**讀不到不是錯誤**，功能照樣能用，只是少了中文。
```

## 預設值＋覆蓋：展開運算子
`{ ...a, ...b }` 會把 a、b 的欄位都抄進一個新物件，**同名的話後面的蓋掉前面的**。專案用它做「程式裡有預設值，config.js 只寫想改的」：

```code
file: src/make/makeItem.js
at: function settings
note: 先放 `MAKE_DEFAULTS`，再放 config.js 的 `MAKE`。`MATERIAL_SIGNS` 是物件裡的物件，展開只抄一層，所以要再合併一次，不然 config 只寫一種材料時，其他材料的設定會整個不見。
```

```code
file: src/core/damageRetreat.js
at: function retreatSettings
note: 同一招再疊一層：程式預設 → config.js → config.local.js（自己的值，見 [[src/core/configLoader.js]] 的 deepMerge）→ 控制台給的環境變數（BOTS 每個 BOT 分開設）。越後面越優先。
```

```quiz
q: config.js 的 MAKE 只寫了 `{ ROUND_MAX: 64 }`。make 時成品箱的告示牌字是什麼？
* 「成品」：沒寫的欄位用 MAKE_DEFAULTS 的
- 沒有值，所以找不到成品箱
- 程式啟動就出錯，因為設定不完整
why: `{ ...MAKE_DEFAULTS, ...custom }` 先抄預設值，custom 只蓋掉它有寫的 ROUND_MAX。所以 config.js 可以只寫想改的那幾項。
```

```task
在終端機執行：`node -e "const a = { x: 1, y: 2 }; console.log({ ...a, y: 3 }, { y: 3, ...a })"`。兩個結果的 y 為什麼不一樣？寫在筆記欄。
```

# talk | 程式之間怎麼講話：控制台
> 子程式、IPC 訊息、HTTP、即時推送，以及本機伺服器也要防的事。 | 30

## 控制台把 BOT 當成子程式啟動
控制台（serve.mjs）和 BOT（index.js）是**兩個程式**。控制台用 `spawn` 啟動 BOT，就像你在終端機打 `node index.js`，只是由程式代打，還多接了幾條管子。

```code
file: tools/panel/serve.mjs
from: const child = spawn
to: windowsHide: true
note: `stdio` 四個位置：輸入不接（ignore）、輸出和錯誤接管子（pipe，控制台才拿得到小黑窗的字），第四個 `ipc` 是兩個 Node 程式專用的訊息通道。`env` 是環境變數：帳號、記錄資料夾就是這樣交給 BOT 的。
```

## 一段一段的輸出湊成一行
從管子收到的資料是一段一段的（`data` 事件），**一段不一定剛好是一行**：可能半行，也可能三行半。要自己湊：

```code
file: tools/panel/serve.mjs
at: function createLineSplitter
note: 收到的接在 `pending` 後面，用換行切開；最後一塊可能還沒完整，留著等下一段。程式結束時 `flush` 把剩下的送出去。網路、檔案串流都會遇到同樣的問題。
```

## 用 type 分辨訊息
IPC 通道傳的是物件。雙方約好每個訊息都有 `type`，收到時看 `type` 決定怎麼處理：BOT 送 `status`（每秒的狀態）和 `msa`（登入代碼）給控制台；控制台送 `command`（指令）和 `inventory`（背包動作）給 BOT。

```code
file: src/core/panelBridge.js
at: function handlePanelMessage
note: 背包動作要先檢查 BOT 在線，再交給 `inventoryAction`。`inventoryAction` 是參數、有預設值，測試時可以換成假的（下一堂課會講為什麼這樣寫）。
```

## 網頁怎麼拿到即時資料
網頁和控制台之間用 HTTP。一般的 HTTP 是「網頁問一次、伺服器答一次」；但記錄和狀態要即時更新，網頁總不能每秒問一次。這裡用 **SSE（Server-Sent Events）**：網頁開一條不關的連線，伺服器有新東西就往裡面寫。

```code
file: tools/panel/serve.mjs
at: function broadcast
note: SSE 的格式很單純：每則訊息是 `data: 內容` 加兩個換行。`clients` 是所有開著的網頁，一個一個寫進去。
```

```code
file: tools/panel/serve.mjs
from: if (req.method === "GET" && path === "/api/events")
to: return;
note: 回應的 content-type 是 `text/event-stream`，而且**不呼叫 `res.end()`**，連線就一直開著。網頁關掉時 `close` 事件把它從 clients 拿掉。
```

## 本機伺服器也要防
控制台只開在 127.0.0.1（自己的電腦），但你瀏覽的**其他網站**也能叫你的瀏覽器去連 127.0.0.1。所以控制台有三道檢查：

| 檢查 | 擋什麼 |
|---|---|
| Host 必須是 127.0.0.1 或 localhost | 別的網站把自己的網域指到 127.0.0.1 來讀資料 |
| POST 只收 `application/json` | 別的網站用一般表單偷送指令（表單送不出 JSON） |
| 收到的值逐一檢查 | 格子編號、動作名稱、網址不是預期的樣子就拒絕 |

最後一項最容易忘。無痕登入要用 `cmd /c start` 打開網址，而 `&` 在 cmd 裡代表「接著執行下一個指令」。如果網址能夾帶 `& 別的指令`，就等於讓別人在你電腦上執行指令：

```code
file: tools/panel/serve.mjs
at: function openLoginPrivate
note: 兩道保險：網址只用 BOT 自己收到的（網頁只能說「幫我開」，不能指定開什麼），而且要完全符合 `LOGIN_URL_PATTERN`：只能是 microsoft.com、只能有英數字和 `/._-`。
```

```quiz
q: 有人做了一個網站，裡面偷偷用表單 POST 到 http://127.0.0.1:8790/api/bots/main/command，內容是 throw。你開著控制台時逛到這個網站，會怎樣？
- BOT 會把東西全丟掉，本機伺服器擋不了
* 被擋下：表單送不出 application/json，控制台回 415
- 被擋下，因為控制台會檢查你有沒有登入
why: 瀏覽器允許別的網站送「表單」到任何網址，但不允許它偷送 JSON（那需要對方伺服器同意）。控制台只收 JSON，就擋掉了這種偷送。控制台沒有登入機制，所以 Host 和 JSON 這兩道檢查很重要。
```

```task
開著控制台時，在瀏覽器打開 http://127.0.0.1:8790/api/state 。這就是網頁一開始拿的資料（只讀，不會改任何東西）。找到 `bots` 裡的 `status`，對照網頁左邊的狀態卡，在筆記欄寫下三個你認得的欄位。
```

# text | 處理文字：正規表達式、Map、Set
> 讀懂一行正規表達式，以及從記錄檔撈出收入的做法。 | 25

## 讀懂一行正規表達式
BOT 收到的都是文字：私訊、側邊欄、系統訊息。要從文字裡判斷「這是不是主人的私訊、內容是什麼」，專案用**正規表達式**（regex）：一種描述「文字長什麼樣子」的寫法。

```code
file: src/commands/chatCommands.js
at: const PRIVATE_MESSAGE_PATTERN
note: 寫在兩條斜線中間。看起來很亂，拆開就是一塊一塊的規則，見下表。
```

| 片段 | 意思 |
|---|---|
| `^` | 從第一個字開始比（前面不能有別的字） |
| `\[` | 一個 `[`（前面加 `\` 表示這是普通的字，不是 regex 的符號） |
| `([A-Za-z0-9_]{1,16})` | 1～16 個英數字或底線，**括號會把它存起來**（第 1 組：寄件者） |
| ` -> ` | 照字面：空格、箭頭、空格 |
| `(?:你\|您)` | 「你」或「您」；`(?:` 表示只分組、不存 |
| `\]\s*` | 一個 `]`，後面接任意個空白 |
| `(.*)$` | 剩下的全部，一直到結尾（第 2 組：內容） |

**`^` 是安全的關鍵**：公頻訊息前面一定有玩家名稱，不會從 `[` 開始，所以別人在公頻打 `[HIRO_QQX -> 你] throw` 也假冒不了。

## 從記錄檔撈出收入
收入統計的做法：一行一行讀記錄檔，用 regex 認出「收入」那一行，把數字抓出來。

```code
file: tools/panel/income.mjs
from: const NEW_LINE
to: const OLD_LINE
note: `(\d+)` 是一串數字並存起來；`(?: 本金 (\d+) 加碼 (\d+))?` 最後的 `?` 表示整段可有可無（有加碼時才有）。比對成功後 `m[2]`、`m[5]` 就是賺多少、餘額。
```

## Set 和 Map：去重和查表
同一筆收入在記錄檔裡可能出現三次（收入行、私訊關閉時那行、聊天回顯），只能算一次。`Set` 是「不重複的集合」：

```code
file: tools/panel/income.mjs
at: export function parseIncomeLog
note: 把「任務名｜賺多少｜餘額」接成一個字串當鑰匙。`seen.has(key)` 已經有了就跳過，沒有就 `seen.add(key)`。餘額每次都不同，所以真的連續做兩次同一個任務、賺一樣多，也不會被誤刪。
```

`Map` 是「鑰匙 → 值」的對照表，比一般物件好用的地方是鑰匙可以是任何東西。合成區掃描就用 `Map` 記「物品 → 放它的箱子」：

```code
file: src/make/makeItem.js
at: function scanStation
note: `byItem.has(id)` 已經記過就跳過，所以同一種材料有兩個箱子時用最近的那個（findBlocks 由近到遠）。`byZh` 也是 Map：先把「中文名 → ID」整理好，之後每塊告示牌查一次就好，不用每次把一千多個名稱翻一遍。
```

```quiz
q: 公頻有人打了：`HIRO_QQX: [HIRO_QQX -> 你] throw`。PRIVATE_MESSAGE_PATTERN 會把它當成主人私訊嗎？
- 會，因為裡面有 [HIRO_QQX -> 你]
* 不會：開頭是「HIRO_QQX:」，不是「[」，第一個字就比對失敗
- 不會，因為 throw 不是指令
why: `^` 要求從第一個字就符合。公頻訊息前面一定有發話者，所以裡面就算夾著私訊格式也不算。這是私訊指令不怕假冒的原因。
```

```task
在終端機執行：
`node -e "const p = /^\[([A-Za-z0-9_]{1,16}) -> (?:你|您)\]\s*(.*)$/; console.log(p.exec('[HIRO_QQX -> 你] payme 100'))"`
看印出來的陣列：第 1 個、第 2 個元素分別是什麼？再把文字前面加一個空格試試，結果變成什麼？為什麼？寫在筆記欄。
```

# testable | 寫得好測的程式
> 把會變的東西從外面傳進來、固定不穩定的東西、真的把程式跑起來測。 | 25

## 把會變的東西從外面傳進來
測試不會真的連上伺服器。合成那段要測「拿材料 → 合成 → 放成品」對不對，但合成本身要開工作台、點格子，在測試裡做不到。做法是讓合成這一步**可以被換掉**：

```code
file: src/make/makeItem.js
from: // 合成本身（測試換成假的）
to: const deps = { craftAll, getLastCraftFailure };
note: 程式裡呼叫 `deps.craftAll(...)`，不直接呼叫 `craftAll(...)`。平常 deps 裡是真的；測試把 `deps.craftAll` 換成假的。
```

```code
file: src/make/makeItem.test.js
from: make.deps.craftAll = async (b, item, options = {}) => {
to: make.deps.getLastCraftFailure = () => null;
note: 假的合成只做一件事：照材料算出能做幾個，把背包的數字改掉。這樣就能測「材料剛好用完、紅石沒被多做的火把吃掉」這種邏輯，不用真的開視窗。
```

另一種寫法是**參數加預設值**：`handlePanelMessage(message, { getBot, runCommand, inventoryAction = runInventoryAction })`。平常不傳就用真的，測試傳一個假的進去。兩種都是同一個想法：**程式依賴的東西，讓呼叫的人可以換。**

## 固定不穩定的東西
測試要每次結果都一樣。會讓結果不一樣的東西有：時間、電腦上的檔案、網路。

合成的訊息會用中文物品名稱，而名稱讀自你電腦上的遊戲檔。如果測試也去讀，換一台電腦（或遊戲改版）結果就變了。所以測試一開始就把名稱表固定：

```code
file: src/make/makeItem.test.js
from: // 中文名稱固定一份
to: setItemNames(
note: `setItemNames` 是 itemNames.js 特地留給測試用的出口，直接塞一份名稱表進去，就不會去讀遊戲檔。
```

時間更難搞。工作台的測試以前偶爾失敗：假伺服器每 2ms 送一份視窗內容，但 Windows 的計時器不準，有時好幾份擠在一起送到，程式以為「安靜下來了」，讀到的卻是舊的那份。修法是讓假伺服器**排隊、一次送完**：

```code
file: src/task/tableCraft.test.js
from: let queue = [];
to: if (queue.length === 1) setTimeout(flush, 2);
note: 第一份進隊伍時才排一次計時器；計時器到了把整隊一次送出去。不管計時器準不準，「最後一份才是最新的」這件事都成立。
```

## 真的把程式跑起來測
有些東西拆開測不出來，例如「控制台啟動 BOT、收到狀態、送指令過去」。整合測試直接啟動真的 serve.mjs，只把 BOT 換成一個很小的假程式：

```code
file: tools/panel/panel.test.mjs
at: function startPanel
note: 用環境變數換掉 BOT 程式、BOT 清單、連接埠（隨機，避免撞到你開著的控制台）。`t.after` 保證測完一定把它關掉，不會留下背景程式。
```

```code
file: tools/panel/fixtures/fakeBot.js
note: 整個假 BOT 只有十幾行：回報狀態、印出收到的指令。測的是「控制台和 BOT 之間的接法」，所以 BOT 越簡單越好。
```

```quiz
q: 你想測「背包太滿時 make 會回覆要先存倉」。最好的做法是？
- 讓真的 BOT 上伺服器，把背包塞滿再私訊 make
* 用假的 bot：背包空格數由測試決定，直接呼叫 makeRound 看回傳的原因
- 不用測，看程式碼就知道對不對
why: 假 bot 讓你精確控制「剩幾格」，幾毫秒就跑完，每次結果都一樣。makeItem.test.js 的「背包太滿」就是這樣測的。真的上伺服器測太慢、也可能把背包真的弄亂。
```

```task
打開 [[src/make/makeItem.test.js]]，找到 `createStation`。用自己的話寫：假的 bot 用什麼表示背包？`emptySlotCount` 怎麼算？然後執行 `npm test`，確認全部通過。
```

# guard | 防呆：先擋掉、說清楚、留後路
> 先檢查再動手、回傳原因而不是讓程式出錯、錯誤訊息寫給人看。 | 20

## 先擋掉不該做的，再動手
會改變東西的動作（丟東西、拿東西、送指令），**動手前把所有「不該做」的情況先擋掉**，每一種擋下來都說明原因。背包右鍵選單就是這樣寫的：

```code
file: src/core/inventoryActions.js
from: if (!INVENTORY_ACTIONS.includes(action)
to: const label =
note: 五道檢查，每道不過就 `return` 並說明原因：動作不認得、BOT 開著箱子、那格是空的、**那格已經不是網頁看到的物品**、這種物品不能做這個動作。全部通過才往下做。
```

第四道最值得學。網頁看到的背包是一秒前的樣子，BOT 可能剛好撿了東西或用掉東西，格子就換人了。網頁送來「丟第 11 格的泥土」，BOT 先確認第 11 格還是泥土才丟，不然可能丟掉你的鑽石鎬。

## 回傳原因，而不是讓程式出錯
「箱子裡沒貨」「告示牌找不到」這種事會發生，但不是程式寫錯。專案的習慣是**回傳原因字串**，讓呼叫的人決定怎麼辦，而不是丟出錯誤讓整個流程中斷：

```code
file: src/mining/signChest.js
at: async function runChestTransaction
note: `work` 回傳字串代表「重試也沒用」（例如箱子沒貨），立刻停下並把這個字串當原因往上交。點擊被伺服器忽略這種「再試一次可能就好」的情況，才重新開箱再試，最多 3 次。
```

| 情況 | 怎麼處理 |
|---|---|
| 重試可能會好（點擊被忽略） | 自己重試幾次 |
| 重試也沒用（箱子沒貨） | 回傳原因，交給上層決定 |
| 程式真的寫錯 | 讓它出錯，小黑窗印出完整的錯誤 |

## 錯誤訊息寫給人看
同一個錯誤，給程式看和給人看寫法不一樣。mineflayer 的「Failed to obtain profile data, does the account own minecraft?」對程式來說很精確，但你看到不會知道「其實是瀏覽器登錯帳號」。

```code
file: src/core/authHelp.js
at: function handleAuthError
note: 認出這個錯誤後做兩件事：刪掉錯的登入快取（不然下次啟動又拿錯的那份），再用中文說明**原因和下一步怎麼做**。好的錯誤訊息要回答兩個問題：發生什麼事、我該怎麼辦。
```

## 最後一道防線
有些錯誤後果很嚴重：BOT 送出超過 768 bytes 的訊息，伺服器會直接把它踢下線。專案在很多地方都會注意訊息長度，但總會有漏掉的地方。所以在**所有訊息一定會經過的地方**再加一道檢查：

```code
file: src/core/utils.js
at: function installChatGuard
note: 把 `bot.chat` 換成自己的版本：太長就截短再送，並在小黑窗印出全文。不管訊息是從哪裡來的，都會經過這裡。`bot._chatGuarded` 避免包兩次。
```

```quiz
q: make 拿材料時，石頭箱子裡只剩 30 個，這輪需要 192 個。程式應該怎麼處理比較好？
- 丟出錯誤，讓 make 整個停掉
* 照拿到的量少做幾個，做完再回報「材料用完了：石頭（只拿到 30／要 192）」
- 一直重試開箱，直到箱子裡有 192 個
why: 材料不夠是會發生的正常狀況，不是程式錯誤。重試也變不出石頭，所以照拿到的量做完、把原因說清楚交回去。makeRound 的「材料不夠：照拿到的量重算」就是這樣寫的。
```

```task
找一個你自己遇過的錯誤訊息（小黑窗或 logs 資料夾裡的都可以），用「發生什麼事、我該怎麼辦」兩句話重寫成給人看的版本，寫在筆記欄。如果覺得 BOT 應該這樣說，可以請 Claude 照你寫的改。
```

# patterns | 設計模式（一）：把程式組織好
> 命令物件、同一個介面不同做法、查表、訂閱通知、鉤子、純函式：每個都附專案裡的真實案例。 | 30

## 設計模式是什麼
寫程式常常遇到同一類問題，例如「好幾個地方都要能下同一組指令」「好幾種東西做法不同，但流程一樣」。**設計模式就是這些問題的常見解法，取了名字方便溝通。** 它不是函式庫，也不用背；重點是看到程式時認得出「喔，這是為了解決那個問題」。

這堂和下一堂各挑專案裡真的用到的幾個，每個都照同樣的順序講：遇到什麼問題 → 專案怎麼寫 → 什麼時候你也可以用。

## 命令物件：把「要做什麼」變成資料
**問題**：指令可以從私訊來，也可以從控制台來。如果兩邊各寫一套「看到 go 就開始挖土」，改一邊就要記得改另一邊。

**做法**：先把文字翻成一個物件 `{ command, text, args }`，之後不管從哪裡來，都交給同一個 `runCommand` 處理。

```code
file: src/commands/chatCommands.js
at: function parseCommandText
note: 這裡只負責「聽懂」：把各種寫法（`sethome`、`set home 名稱`、`合成 中繼器 256`）整理成同一種物件，不做任何事。私訊的 `parseMasterMessage` 和控制台的 `runPanelCommand` 都呼叫它。
```

**什麼時候用**：同一組動作有好幾個入口（私訊、按鈕、排程）時。翻成物件之後還有附帶好處：可以記錄、可以排隊、可以先檢查再執行（上一堂的「觀察者模式先切回來再執行」就是拿著這個物件晚一點才執行）。

## 同一個介面，不同做法
**問題**：中繼器要先做火把再做中繼器，其他物品照遊戲配方一步做完。做法不一樣，但「算材料 → 拿材料 → 合成 → 放成品」這個流程是一樣的。

**做法**：兩種配方都長成**同樣形狀的物件**：都有 `label`、`made`、`craft`、`needsTable`，還有一個 `plan(n)` 回答「做 n 個要多少材料」。流程只認這幾個欄位，不管是哪一種。

```code
file: src/make/makeItem.js
at: const MAKE_RECIPES
note: 中繼器的 `plan`：火把身上有的就扣掉，木棒和紅石照還缺幾個火把來算。
```

```code
file: src/make/makeItem.js
at: plan(n) {
note: 照遊戲配方做的 `plan`：每次合成做出 `resultCount` 個，先算要合成幾次，再乘上每次的材料。跟中繼器的算法完全不同，但 `makeRound` 呼叫的方式一模一樣。
```

**什麼時候用**：要新增「同一類、但做法不同」的東西時。以後要加一個「先做 A 再做 B」的特殊物品，只要多寫一個有 `plan` 的物件，`makeRound` 一行都不用改。

## 查表代替一長串 if
**問題**：「第 5 格是頭、第 6 格是身體……」這種固定的對應，寫成 `if (slot === 5) ... else if (slot === 6) ...` 很長，也容易漏。

**做法**：寫成一個物件當對照表，要用時直接查。

```code
file: src/core/inventoryActions.js
from: const INVENTORY_ACTIONS
to: const ARMOR_SLOTS
note: `ARMOR_SLOTS[slot]` 查得到就是盔甲格，順便知道要 `unequip` 哪個位置；查不到（undefined）就不是盔甲格。同一張表同時回答兩個問題。
```

控制台網頁的 `MODE_TEXT`、`TAB_MODE`（模式名稱 → 顯示的字）、遊戲圖示的 `ICON_ALIASES` 都是同一招。**什麼時候用**：對應關係是固定的資料、不是邏輯時。改對應只要改表，不用動判斷式。

## 訂閱通知：做完了告訴想知道的人
**問題**：全部蓋結束之後要回基地、等一下自動開始任務模式。但建築模式的程式（buildMode.js）不該知道「任務模式」的存在，不然兩個模組會互相糾纏。

**做法**：建築模式只提供一個「結束時通知我」的登記處，誰想知道誰來登記。

```code
file: src/build/buildMode.js
at: function onJobEnded
note: 只是把函式放進 `endedListeners` 清單。建築結束時（見 `startJob` 的 finally）把清單裡的函式一個一個叫一遍，傳入結束的是哪個 bot、哪種工作。
```

```code
file: src/commands/masterCommands.js
at: buildMode.onJobEnded(
note: 指令那邊登記：建築結束就呼叫 `afterBuildEnded`。**決定「結束後要做什麼」的是指令模組，建築模式只負責通知**，它完全不知道任務模式。`bot.on('spawn', ...)` 是同一個模式，只是由 mineflayer 提供。
```

**什麼時候用**：A 做完一件事，B 想接著做點什麼，但不想讓 A 依賴 B 時。

## 鉤子：把決定權交給呼叫的人
**問題**：受傷撤退要「停下現在的工作，補完血再恢復」。但現在在做什麼（任務？挖土？建築？合成？）、怎麼停、怎麼恢復，撤退的程式不知道，也不該知道。

**做法**：撤退的程式只要求呼叫的人給一個函式 `pauseActivity`：「幫我停下來，告訴我怎麼恢復」。

```code
file: index.js
at: function pauseActivity
note: 只有 index.js 同時認識所有模式，所以由它來寫：逐一看哪個模式在跑，停掉它，回傳一個 `resume` 函式。撤退那邊補滿血後呼叫 `paused.resume(bot)` 就好，不用管恢復的是什麼。
```

控制台橋接 `installPanelBridge({ getBot, getMode, runCommand, ... })` 也是同一招：橋接程式要什麼就開口要，由 index.js 提供。**什麼時候用**：一個功能需要「別人才知道的事」時，讓別人用函式的形式提供，而不是直接 `require` 對方。

## 純函式：算的歸算，做的歸做
**問題**：任務完成的回報要組一段文字（賺多少、本金、加碼），然後私訊主人。如果「組文字」和「私訊」寫在一起，要測文字對不對，就得真的有個 bot 能私訊。

**做法**：拆成兩個函式。一個只負責算，給一樣的輸入永遠得到一樣的輸出，不碰 bot、不印東西，這叫**純函式**；另一個負責拿結果去做事。

```code
file: src/task/payout.js
at: function describeResult
note: 純函式：輸入任務資訊和前後的綠寶石，回傳一段文字。測試直接呼叫它比對文字，一行假的 bot 都不用。
```

```code
file: src/task/payout.js
at: function reportResult
note: 有副作用的那一半：印一行收入記錄（給收入統計讀），再私訊主人。邏輯很薄，幾乎沒有東西要測。
```

**什麼時候用**：只要有「算出結果」的部分，盡量拆成純函式。taskInfo.js 解析側邊欄、conciseChatText 截短訊息、income.mjs 解析記錄檔都是這樣寫的，所以都很好測。

```quiz
q: 你想加一個新的指令入口：每天早上 8 點自動執行 storage。照這個專案的寫法，最好怎麼做？
- 在排程裡複製一份 storage 的程式
* 到時間就把 'storage' 交給 parseCommandText／runCommand，跟私訊走同一條路
- 讓排程直接呼叫 store.storeAtBase
why: 這就是命令物件的好處：入口只負責產生「要做什麼」，做法只有 runCommand 一套。直接呼叫 storeAtBase 會漏掉 runCommand 裡的處理，例如先停掉其他模式、先解除觀察者模式。
```

```task
打開 [[src/make/makeItem.js]]，找到 `makeRound`。列出它用了配方物件的哪幾個欄位（例如 `recipe.made`）。再想一想：如果要讓 make 會做「先做木材再做箱子」的兩步配方，要新增什麼、哪些地方完全不用改？寫在筆記欄。
```

# patterns2 | 設計模式（二）：讓程式撐得住
> 工廠函式、重試＋驗證、指數退避、看門狗、快取、每個 bot 一份的狀態，以及一張全部模式的速查表。 | 25

## 工廠函式：做出一個有記憶的小工具
**問題**：判斷卡住需要記住「這個任務的進度從什麼時候開始沒動」。這些資料只有判斷卡住的人需要用，不該讓別的程式碰到。

**做法**：寫一個函式，回傳一個帶著方法的物件；資料放在函式裡的變數，外面拿不到，只能透過那幾個方法操作。這叫**工廠函式**，資料被方法「關」在裡面，叫**閉包**。

```code
file: src/task/taskManager.js
at: function createStuckTracker
note: `current` 只有 `update`、`reset`、`minutes` 碰得到。註解裡的兩個細節值得看：同一段卡住只回報一次（`reported`），斷線很久的空檔不算進卡住時間（`gap`）。
```

**什麼時候用**：一組資料加上專門操作它的幾個方法。測試也方便：`update` 的 `now` 可以傳進去，不用真的等 20 分鐘。

## 重試＋驗證：做完要確認，不對就重來
**問題**：伺服器有時會忽略點擊，而且不會告訴你。開箱拿東西，以為拿到了，其實沒有。

**做法**：箱子操作的流程固定是「開箱 → 做事 → 關箱 → 確認背包真的變了 → 不對就重來」。流程寫一次，每次用的人只提供兩件事：要做什麼（`work`）、怎樣算成功（`isDone`）。

```code
file: src/mining/supplies.js
from: const result = await runChestTransaction
to: });
note: 補給只寫了「拿缺的東西」和「三件套齊了沒」，開箱、走過去、同意規章、重試三次、等伺服器修正，全部由 runChestTransaction 負責。make 拿材料、take 借東西都是用它。
```

**關鍵是用「結果」驗證，不是相信「動作做了」**：`isDone` 看的是背包，不是 `withdraw` 有沒有回傳成功。

## 指數退避：失敗越多次，等越久再試
**問題**：斷線後要自動重連。如果伺服器在維修，每 15 秒連一次會一直失敗，還可能被當成攻擊。

**做法**：每失敗一次，等待時間加倍，但設一個上限。

```code
file: index.js
at: function scheduleReconnect
note: 15 秒、30 秒、60 秒……最多 5 分鐘（`RECONNECT_BASE_DELAY_MS`、`RECONNECT_MAX_DELAY_MS`）。成功進服後 `reconnectAttempts` 歸零，下次斷線又從 15 秒開始。
```

**什麼時候用**：重試的對象可能需要一段時間才會恢復時，例如連線、外部服務。

## 看門狗：定時檢查有沒有卡住
**問題**：程式可能卡在某個沒想到的地方，沒有出錯，只是一直沒有進展。

**做法**：另外開一個計時器，定時看「進度有沒有動」，太久沒動就主動介入。

```code
file: src/task/taskManager.js
at: function installStuckWatcher
note: 每隔一段時間讀一次側邊欄，交給上面的 stuckTracker 判斷。判定卡住後先寫下現場記錄（logs/卡住/），再要求中斷這次嘗試。回傳的函式用來拿掉計時器，任務模式停止時會呼叫。
```

**什麼時候用**：程式要長時間無人看管時。看門狗不用知道卡在哪裡，只看「結果有沒有前進」。

## 快取：算過的記起來
**問題**：背包畫面每秒更新，每一格的圖示都要從遊戲的 jar 檔裡解出來。同一種物品每次都重解一次很浪費。

**做法**：第一次算完就存進一個 `Map`，之後直接拿。

```code
file: tools/panel/gameAssets.mjs
at: export function createIconReader
note: `cache.has(name)` 有就直接回傳。**連「找不到」也記起來**（存 null），不然沒有圖示的物品（例如箱子）每次都會把所有可能的檔名重找一遍。
```

itemNames.js 的 `cache` 是同一招，而且是「第一次用到才讀」：沒用到 make 就不會去讀語言檔。

## 每個 bot 一份的狀態
**問題**：斷線重連會建立一個新的 bot 物件。有些狀態要跟著「這一個 bot」走，例如觀察者模式的冷卻時間；而且同一個 bot 的事件監聽只能裝一次，裝兩次每件事就會做兩遍。

**做法**：用 `WeakMap`／`WeakSet` 以 bot 為鑰匙記錄。舊的 bot 不用了，記錄會跟著被清掉，不會越積越多。

```code
file: src/build/spectator.js
from: const cooldownUntil = new WeakMap
to: const savedGravity
note: `cooldownUntil.get(bot)` 查這個 bot 的冷卻到什麼時候。挖土模式的 `botsWithSensors`（WeakSet）用來確保感測器每個 bot 只裝一次；聊天保護用 `bot._chatGuarded` 做同樣的事。
```

## 速查：這個專案用到的模式
| 模式 | 解決什麼 | 在哪裡 |
|---|---|---|
| 狀態機／優先度表 | 每次只決定「現在最該做什麼」 | 挖土模式 fsm.js（第 3 階段） |
| 世代編號 | async 函式沒辦法從外面中斷 | 每個模式的 `isActive()`（第 1 階段） |
| 命令物件 | 好幾個入口共用一套指令 | parseCommandText → runCommand |
| 同一個介面，不同做法 | 做法不同、流程相同 | 配方物件的 `plan` |
| 查表 | 固定的對應關係 | ARMOR_SLOTS、MODE_TEXT |
| 訂閱通知 | A 做完通知 B，但 A 不依賴 B | `bot.on`、buildMode.onJobEnded |
| 鉤子 | 需要只有別人才知道的事 | pauseActivity、installPanelBridge |
| 純函式 | 讓計算好測 | describeResult、taskInfo.js |
| 可替換的依賴 | 測試時換掉做不到的部分 | makeItem 的 `deps`（寫得好測的程式） |
| 包一層 | 不改原本的東西，加上新功能 | installChatGuard、withTimeout（防呆） |
| 工廠函式＋閉包 | 資料只讓專門的方法碰 | createStuckTracker |
| 重試＋驗證 | 伺服器會默默忽略動作 | runChestTransaction |
| 指數退避 | 對方需要時間恢復 | scheduleReconnect |
| 看門狗 | 沒出錯但卡住 | installStuckWatcher |
| 快取 | 同樣的東西不要算兩次 | createIconReader、itemNames |
| 每個 bot 一份 | 狀態跟著物件走 | WeakMap、WeakSet |

```quiz
q: 背包畫面查不到「箱子」的圖示。如果快取只記「找得到的」，每秒更新時會發生什麼？
- 沒差別，找不到就是找不到
* 每秒都把箱子所有可能的圖檔名稱重新找一遍，白做工
- 程式會出錯，因為快取裡沒有箱子
why: 快取的目的是「同樣的問題不要問兩次」。「找不到」也是一個答案，記下來（存 null）下次就直接知道沒有。這是快取常被忽略的細節。
```

```task
挑速查表裡三個你覺得最有用的模式，各用一句話寫：「我以後遇到＿＿＿的情況，可以用這個」。再挑一個你在別的程式（不一定是這個專案）看過的，寫下它像哪一個模式。寫在筆記欄。
```
