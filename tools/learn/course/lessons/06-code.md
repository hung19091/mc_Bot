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
note: 同一招再疊一層：程式預設 → config.js → 控制台給的環境變數（bots.js 每個 BOT 分開設）。越後面越優先。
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
note: 用環境變數換掉 BOT 程式、bots.js、連接埠（隨機，避免撞到你開著的控制台）。`t.after` 保證測完一定把它關掉，不會留下背景程式。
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
