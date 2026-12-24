% 第 2 階段　啟動、連線與指令

# boot | 從 node index.js 到進入伺服器
> 啟動順序、事件、斷線重連。 | 20

## 先看全貌
```widget
boot
```

## 建立 BOT
```code
file: index.js
at: function createBotInstance
note: 順序有意義：側邊欄追蹤（`installSidebarTracker`）**必須在登入前裝好**，才收得到進服時伺服器一次送來的整份計分板。
```

## 進服之後
```code
file: index.js
from: bot.once('spawn'
to: });
note: 任務模式優先：斷線前在跑任務，或程式剛啟動的第一次登入且 `config.js` 的 `TASK_AUTO_START` 是 true（預設），就直接進任務模式並 `return`，不會再恢復挖土；自動開始時會私訊主人。斷線重連只恢復斷線前在做的事，主人私訊 stop 停下後斷線，重連也不會自己開始。
```

```quiz
q: BOT 在跑任務模式時斷線，重連後會怎樣？
- 停在原地等主人私訊
* 自動回到任務模式
- 改成挖土模式
why: end 事件記下 resumeTaskAfterReconnect = true，新的 bot spawn 時看到它就重新啟動任務模式。
```

## 斷線重連
```code
file: index.js
from: bot.on('end'
to: });
note: 迴圈綁在舊的 bot 物件上，所以斷線時一定要先停掉，重連後在新的 bot 上重新開始。
```

```code
file: index.js
at: function scheduleReconnect
note: 指數退避：15 秒、30 秒、60 秒…最多 5 分鐘。成功進服（spawn）時 `reconnectAttempts` 歸零。
```

```quiz
q: 連續重連失敗 3 次後，第 4 次要等多久？（RECONNECT_BASE_DELAY_MS = 15000）
- 15 秒
- 60 秒
* 120 秒
why: 第 1 次 15×2⁰、第 2 次 15×2¹、第 3 次 15×2²＝60、第 4 次 15×2³＝120 秒，還沒到 300 秒上限。
```

## 控制台（網頁介面）
雙擊「啟動控制台.bat」會開一個本機網頁 http://127.0.0.1:8790/：看狀態（在線、模式、任務進度、綠寶石、血量、位置）、按按鈕下指令、看即時記錄。原本的「啟動BOT.bat」照樣能用，是不開網頁的備用方式。

控制台本身不連伺服器，它把 index.js 當成另一個程式啟動，兩邊用 IPC（程式之間的訊息通道）講話：BOT 每秒回報一次狀態；按鈕送來的指令跟私訊走同一套流程，所以私訊 BOT 的功能完全不受影響。BOT 的輸出照樣印在控制台的小黑窗，也照樣寫進 logs/。

```code
file: src/core/panelBridge.js
at: function installPanelBridge
note: 直接跑 node index.js 時沒有 IPC（process.send 不存在），這裡什麼都不做；控制台關掉（IPC 斷了），BOT 程式跟著結束。
```

```code
file: src/commands/masterCommands.js
at: function runPanelCommand
note: 跟私訊一樣交給 runCommand；回覆也照樣私訊主人，並印在小黑窗和控制台。
```

### 背包畫面
右邊切到「背包」可以看 BOT 身上每一格：裝備、副手、背包、快捷欄（選中的那格會亮框），工具有耐久條，右邊列出每種物品的合計。物品的中文名稱和圖示直接讀你電腦上遊戲的檔案（啟動器的繁中語言檔、client.jar 裡的圖），不放進專案；找不到遊戲檔就顯示英文 id。箱子、盾牌這類遊戲裡用 3D 模型畫的東西沒有平面圖，用文字方塊代替。

```code
file: tools/panel/gameAssets.mjs
at: export function findGameAssets
note: 從 config.js 的 Litematica 資料夾往上找到啟動器（Prism），再找官方啟動器的 .minecraft。
```

### 收入統計
右邊切到「收入」看今天、7 天、30 天賺了多少：總收入、完成幾個、平均每個、時薪（只算做任務的時間）、跳過幾次，今天看每小時、多天看每天的長條圖，還有依任務的合計和最近完成的清單。資料直接從 logs/日期.txt 讀：任務發完獎時 BOT 一定會記一行「💵 [收入]」（主動私訊開不開都記），以前的記錄則讀私訊回報那行。

```code
file: tools/panel/income.mjs
at: export function parseIncomeLog
note: 同一筆可能出現好幾次（收入行、私訊關閉時的那行、聊天回顯），用「任務名＋賺多少＋餘額」認出來只算一次。
```

### 任務規則
右邊切到「任務規則」列出 tasks.js 每一條：符合什麼字、跳過／原地等／執行步驟、每一步做什麼（物品換成中文名），還有在檔案第幾行、是不是在待新增區。上方會顯示目前任務套用哪一條（跟 BOT 一樣由上往下找第一個符合的），沒有設定的話用黃字提醒。這裡只是看，改規則還是改 tasks.js，存檔後 BOT 自己會更新，網頁按「重新整理」就看得到。

```code
file: tools/panel/taskList.mjs
at: export function locateRules
note: 規則照順序一條一個 match:，用第幾個 match: 對到行號；對不上才用 match 的文字去檔案裡找。
```

### 設定畫面（寫 config.local.js）
控制台上方的「⚙ 設定」打開一個表單：主人 ID、BOT 帳號、伺服器、回基地的指令、告示牌擁有者、第二個 BOT、任務用的地點、合成區、建築模式。還沒設定好（沒有 config.local.js、必填沒填、還是範本的「你的…」）時，一打開控制台就會自動跳出來，所以新使用者不用自己開檔案改。

按儲存時控制台先檢查（帳號格式、指令要 `/` 開頭、兩個 BOT 不能同帳號），有錯就整份不存；對的話把表單的值**蓋到原本的 config.local.js 上**：表單沒有的欄位（例如自己加的 `DAMAGE_RETREAT`）照留，舊檔先備份成 `config.local.js.bak`，再重讀設定。BOT 都沒在跑的話分頁會照新的 `BOTS` 重建；BOT 正在跑的要重開 BOT 才會用新設定。

```code
file: tools/panel/setup.mjs
at: export function validateSetup
note: 只回傳錯誤清單或整理好的值，不碰檔案，所以很好測。寫檔的是 renderLocalConfig（把值寫成 JS 文字，字串一律跳脫引號和反斜線，碰到函式就拒絕）和 writeLocalConfig（先備份）。
```

### 同時開兩個 BOT
要開哪些 BOT 寫在 `config.local.js` 的 `BOTS`，最多兩個，每個一個分頁。每個都寫 `username`（遊戲帳號），第一個是主要的 BOT，直接開小黑窗時也登入它（程式會把它放進 `BOT_OPTIONS.username`，那裡只留伺服器連線設定）；可以加 `autoStart: false` 打開控制台時先不啟動。其他設定（主人 ID、伺服器、tasks.js、箱子告示牌）兩個共用。

兩個 BOT 各跑一個 index.js。程式裡有很多「整個程式只有一份」的狀態（挖土、任務、建築進行到哪），放在同一個程式會互相打架；分開跑就不用改它們。控制台啟動時把帳號和記錄檔資料夾用環境變數交給 BOT 程式：第一個照舊寫 `logs/`，第二個寫 `logs/帳號名稱/`；小黑窗每行前面會加帳號名稱。

```code
file: tools/panel/botList.mjs
at: export function resolveBotList
note: 同一個帳號寫兩次會略過：同帳號開兩個會互相擠下線。寫錯的地方網頁上方會用紅字提醒。
```

兩個 BOT 共用同一批箱子（裝備區、倉儲區、釣竿飼料區），同時去拿同一把工具時，晚到的可能拿不到；需要的話在箱子裡多放幾份。

### 受傷撤退（保護不能死的帳號）
`BOTS` 裡寫 `retreatOnDamage: true` 的 BOT（或 `DAMAGE_RETREAT.enabled`），只要掉一次血就停下手邊的事、傳送回基地；在任務模式的話再送 `/qskip` 跳過這個任務。接著吃到飽食度滿、等血回滿（身上沒吃的會去裝備區拿牛排），再繼續原本在做的事。控制台分頁這段時間顯示「撤退」。

```code
file: src/core/damageRetreat.js
at: function installDamageRetreat
note: 剛登入、重生那幾秒血量會跳動，不算受傷；撤退途中再掉血也不會重來一次。停下、恢復哪個模式由 index.js 的 pauseActivity 決定。
```

打怪任務、會摔落的任務一定會掉血，開著這個開關就等於這些任務都會被跳過。


BOT 程式意外結束（崩潰）時，控制台 10 秒後自動重開；按「關閉 BOT」的不會重開。網頁只接受本機連線，送指令也只收 JSON，別的網站沒辦法偷偷叫 BOT 做事。


## 被踢出時印出原因
```code
file: index.js
from: bot.on('kicked'
to: });
note: 1.20.3 之後踢出原因是 NBT 文字元件，直接印會變成一大坨物件，所以先用 `chatToText` 轉成純文字。
```

# commands | 私訊指令：誰的話才算數
> 只認主人的私訊，公頻打的字假冒不了。 | 20

## 解析：只接受伺服器私訊的格式
```code
file: src/commands/chatCommands.js
from: const PRIVATE_MESSAGE_PATTERN
to: const TELEPORT_REQUEST_PATTERN
note: 私訊是系統訊息「[寄件者 -> 你] 內容」。公頻訊息前面一定有玩家名稱或頭銜，**沒辦法以「[」開頭**，所以別人在公頻打同樣的字也沒用。
```

```code
file: src/commands/chatCommands.js
at: function parseMasterMessage
note: 三道關：位置必須是 system → 不是 BOT 自己送出的回顯 → 寄件者完全等於主人 ID。
```

```widget
chat
```

```quiz
q: 路人在公頻打「[HIRO_QQX -> 你] throw」，BOT 會丟東西嗎？
* 不會：公頻訊息位置是 chat，而且前面有路人的名字
- 會：文字完全一樣
- 會，但只丟一疊
why: 第一關就要求 position === 'system'；公頻訊息也不可能以「[」開頭。
```

## 處理：一個 switch
```code
file: src/commands/masterCommands.js
at: function handleChatMessage
note: 主人的 tpa／tpahere 請求最先處理（自動 /tpaccept）。go、stop、throw 都會先 `stopTaskMode()`，保證兩種模式不會同時跑。storage 例外（`storeNow`）：挖土中就插隊存倉；任務模式中先停任務、回基地存倉，存完重新開始任務模式，不會跑去挖土。
```

````task
練習加一個指令 `ping`，回覆「pong」（**看完還原**）：
1. 在 [[src/commands/chatCommands.js]] 的 `COMMANDS` 加上 `'ping'`。
2. 在 [[src/commands/masterCommands.js]] 的 switch 加上：
   ```js
   case 'ping':
     replyMaster(bot, 'pong');
     return;
   ```
3. 執行 `npm test`，確認測試仍然全過；重開 BOT 私訊 `ping` 看看。
4. 把兩處改動刪掉還原。
````

## here：讓 BOT 告訴你座標
```code
file: src/commands/masterCommands.js
at: function reportMasterSpot
note: 讀的是**你**（主人）的位置和面向，不是 BOT 的。BOT 要看得到你（同一個區域、在視距內）才讀得到。
```

```quiz
q: 為什麼 here 印出的座標要用 floored()？
- 讓數字比較短
* goto 要的是「方塊座標」（整數），玩家實際位置是小數
- mineflayer 不接受負數
why: 站在 (-958.7, 17, 327.3) 其實是站在方塊 (-959, 17, 327) 上。goto 會走到那一格的正中央。
```

## sethome：把 BOT 的位置存成任務傳送點
和 here 相反：here 讀**你**的位置，sethome 用的是 **BOT** 的位置。常見流程是先 `/tpahere` 把 BOT 叫到任務點，再私訊 `sethome fish1`（不寫名稱就自動取 `t月日時分`）。

```code
file: src/commands/homes.js
at: async function setHome
note: 送出 `/sethome 名稱` 後等 3 秒，收集伺服器的系統訊息一起私訊回來，所以設定失敗（例如 home 數量滿了）你也看得到原因。名稱只收英數與底線。
```

```quiz
q: 私訊 BOT「sethome 釣魚點」會怎樣？
* BOT 不送指令，回覆名稱只能用英文、數字、底線
- BOT 送出 /sethome 釣魚點
- BOT 自動改名成 t 開頭的名稱
why: 多數伺服器的 home 名稱不收中文，與其送出去失敗，不如先擋下來說清楚。
```

## wp：叫 BOT 傳送到某個傳送點
私訊 `wp HIRO_NAGA`，BOT 會先停掉挖土、任務模式與試跑（不然傳走後它們會在新地方亂走），再送 `/warp HIRO_NAGA`，等傳送完私訊回報前後位置。常和 sethome 搭配：先 wp 到附近、再 tpahere 微調、最後 sethome。名稱只收英數、底線、`-`、`.`，有空白就不認，避免夾帶其他指令。

```code
file: src/commands/masterCommands.js
at: function warpTo
```

## payme：叫 BOT 轉帳給你
私訊 `payme 10000`，BOT 送 `/pay 你的ID 10000`。數字只收大於 0 的整數（不要逗號），不對就回用法、不送指令。送出後 3 秒內收集伺服器的回覆，並比對側邊欄的綠寶石餘額：回覆像錯誤訊息（餘額不足、找不到玩家…），或餘額沒減少，就在小黑窗印出 `❌ [payme] 轉帳 … 失敗：…` 並私訊你原因；餘額有減少就回報成功；讀不到餘額又只有一般回覆時說「看不出成功沒」，附上伺服器說的話。

```code
file: src/commands/masterCommands.js
at: async function payMaster
```

## notify：開關 BOT 主動私訊你
BOT 自己發起的私訊（上線打招呼、存倉失敗、補給失敗、卡住跳過、存檔自動重讀規則…）**預設關閉**，只印在小黑窗與記錄檔，前面標 `🔕 [私訊主人已關閉]`。私訊 `notify` 切換開關，`notify on`／`notify off` 直接指定。回覆你指令的私訊（reload、payme、wp…）不受影響，一定會回。重開 BOT 會回到關閉；想預設開著，在 config.js 加 `MASTER_NOTIFY: true`。

```code
file: src/core/utils.js
at: function notifyMaster
```

## 長訊息只送精簡版

分流伺服器限制每則訊息 768 bytes，中文一個字 3 bytes，超過不是被擋下，而是整個連線被踢掉（實測：打錯指令時 BOT 回整段說明 778 bytes，「Cannot receive string longer than 768 (got 778 bytes)」）。

所以 BOT 送出的每一則訊息都經過一個共用檢查：放得進一則（700 bytes、240 字內）就原樣送；太長就只送精簡版，盡量在「、」「；」這類標點後面截斷，結尾加「…（詳見小黑窗）」，全文印在小黑窗。打錯指令時也只回指令名稱，各指令的說明印在小黑窗。

```code
file: src/core/utils.js
at: function installChatGuard
note: 包住 bot.chat，聊天、指令、私訊都會經過這裡；私訊主人另外由 chatToMaster 先做成精簡版。
```

## test：不等任務出現，直接試跑一條規則
新寫的規則不用等側邊欄真的抽到那個任務。私訊 `test 甜莓 30`：BOT 會在 tasks.js 找 match 含「甜莓」的規則，照步驟實際跑 30 秒（沒寫秒數就是 60 秒），時間到就停、把借來的東西放回去、回家，再私訊結果。試跑期間會先關掉挖土與任務模式，私訊 `stop` 可以中止。

```code
file: src/task/testRun.js
at: async function runTaskTest
note: 用兩個判斷：alive 是「沒被喊停」，isActive 再加上「還沒到時間」。時間到只是讓步驟停下，歸還和回家還是要做，所以那段用 alive。
```

```quiz
q: 私訊「test 苦力怕」，tasks.js 裡有「擊殺 苦力怕」和「苦力怕」兩條規則，會跑哪一條？
* 排在前面的「擊殺 苦力怕」，並告訴你還有 1 條也符合
- 兩條都跑
- 兩條都不跑，要你打更完整
why: 照 tasks.js 的順序挑第一條有步驟的規則；想試另一條就把關鍵字打完整一點。
```
