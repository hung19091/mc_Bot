% 第 6 階段　維運與畢業

# test | 跑測試
> 改完程式先跑 npm test，不用上伺服器就知道有沒有改壞。 | 15

## 一個指令
```code
file: package.json
note: `npm test` 會找出所有 `*.test.js` 一起跑。全部顯示 ✔、最後 `fail 0` 才算通過。
```

## 不用連線也能測：假的 bot
測試不會真的登入伺服器，而是做一個「只有需要的部分」的假 bot。例如測側邊欄追蹤，只需要能收封包的 `_client`：

```code
file: src/core/scoreboard.test.js
at: function createFakeBot
note: `EventEmitter` 可以手動 `emit` 封包，模擬伺服器送資料。能拆成**純函式**的邏輯（像 taskInfo.js、describeResult）最好測，這也是專案盡量把判斷寫成純函式的原因。
```

```code
file: src/task/taskRules.test.js
at: test('目前的 tasks.js 格式正確'
note: 這條測的是**你的** tasks.js。改完規則跑 `npm test` 就能先抓到拼錯的方塊名稱。
```

```quiz
q: 你改了 tasks.js，BOT 也開著。最快知道有沒有寫錯的方法？
* 存檔後看小黑窗或私訊：BOT 會自動檢查並回報
- 重開 BOT
- 等到遇到那個任務才知道
why: 存檔自動重新讀取並檢查；不開 BOT 時則用 npm test。
```

# debug | 看 log 找問題
> 常見症狀、原因、去哪裡看。 | 20

## 記錄檔（logs 資料夾）
小黑窗的每一行都會同時存到 `logs/日期.txt`（例如 `logs/2026-12-20.txt`），前面加上到毫秒的時間；跨過午夜自動換新檔。小黑窗被關掉或捲過去也找得回來，斷線、卡住時可以對時間看前後發生什麼事。

```code
file: src/core/logFile.js
at: function installLogFile
note: 直接接在 stdout / stderr 上，所以套件自己印的錯誤也記得到。stderr 來的行多標 `[錯誤]`，搜尋這兩個字就能找出所有錯誤；程式崩潰會記一行「💥 程式崩潰」加完整錯誤位置，結束時記下結束代碼。只旁聽不接手，崩潰時小黑窗的行為跟原本一樣。logs 資料夾不會被提交。
```

## 症狀對照表
| 小黑窗看到 | 原因 | 怎麼辦 |
|---|---|---|
| `讀不到側邊欄的任務資訊` | 側邊欄被關掉，或伺服器沒送 | 遊戲裡 `/info` 打開側邊欄；私訊 `board` 確認 |
| `遇到還沒設定的任務` | `tasks.js` 沒有符合的 match | 加一條規則，存檔即生效 |
| `離目標還有 N 格，前面的傳送可能沒成功` | warp 指令錯、傳送冷卻、等待秒數太短 | 看「指令後位置」那行；調 `wait` |
| `目標 (...) 是實心方塊` | goto 填成腳下方塊 | y 加 1，或站上去私訊 `here` |
| `No path` 之後 `改為直接走向` | pathfinder 判定沒路 | 16 格內會自動直走；更遠就加中繼 goto |
| `🚫 … 被伺服器擋下` | 公共農田不准採那格 | 用 `notOn` 或 `mature` 先排除 |
| `tasks.js 有錯，繼續用舊規則` | 語法或格式錯誤 | 照列出的行號與原因修 |
| `被伺服器踢出：…` | 伺服器踢人（閒置、維修…） | 會自動重連，原因照著看 |
| `BOT 死亡（第 N 次），重生後從第一步重新開始` | 任務中被燒死、摔死、被怪打死 | 自動從規則第一步（/warp）重跑；10 分鐘內死 3 次會關掉任務模式，先去現場看危險 |
| `離開定點，目前在 …，上一個動作：…` | 骨粉定點被推開或被樹擠開 | 會自動踏回去；常出現就看「上一個動作」找原因 |
| 小黑窗很久沒新訊息，按右鍵才一口氣跳出來（例如斷線重連） | Windows 小黑窗的「快速編輯模式」：點到視窗就進入選取，所有輸出被暫停，BOT 整個卡住 | `啟動BOT.bat` 開頭會關掉快速編輯（`tools/disable-quickedit.ps1`）；用別的方式開的話，視窗標題列右鍵 → 內容 → 取消「快速編輯模式」 |

## 任務步驟失敗後的流程
```code
file: src/task/taskManager.js
from: await runSteps(bot
to: return;
note: 失敗訊息同一個任務只私訊一次；修好 tasks.js 存檔後，提醒會重置（`resetTaskNotices`），下次失敗會再私訊。
```

## 存檔後誰負責回報
```code
file: src/commands/masterCommands.js
at: function announceTaskReload
note: 小黑窗列出**全部**錯誤，私訊只摘要前 3 條（私訊有長度限制）。
```

## 不能提交的東西
- 微軟登入的快取由 mineflayer 存在你的使用者資料夾，不在專案裡，不會被提交。
- `node_modules/`、`logs/` 已經在 `.gitignore`，不要提交（記錄檔可能有私訊內容）。
- `tools/learn/course/progress.json` 是你在這個網站的學習進度，想跨電腦同步才提交。

# grad | 畢業任務
> 不給步驟，自己完成。 | 45

## 任務一：新增一個真實任務
下次遇到「遇到還沒設定的任務」的私訊時，自己完成整套：決定 skip／idle／steps → 用 `here` 取得座標 → 寫進 `tasks.js` → 存檔看回報 → 讓 BOT 實際做一次，確認收到「✅ 任務完成」的私訊。

```task
完成後在筆記欄記下：任務名稱、你寫的規則、第一次跑有沒有失敗、失敗訊息是什麼。
```

## 任務二：調整一個數值
挑一個你覺得不合適的等待時間（例如 `TASK_CONFIG` 的 `pollMs`、`payout.quietMs`，或 `harvest.js` 的 `rejectedSkipMs`），改掉它、跑 `npm test`、上伺服器觀察差異。

```task
在筆記欄寫下：改了哪個值、從多少改成多少、為什麼、實際效果如何。
```

## 任務三：講出完整流程
不看教材，用自己的話寫出：「側邊欄出現『尚無任務 可接取』，到你收到收入私訊」之間，經過了哪些檔案、各做了什麼。

```quiz
q: 下列哪個順序是對的？
- 執行 steps → 接任務 → 等進度滿 → 等獎金 → 回家
* 接任務 → 找規則 → 執行 steps → 等進度滿 → 停掉採收 → 等獎金 → 私訊 → 回家
- 接任務 → 等獎金 → 執行 steps → 回家
why: 對照 taskflow 模擬器的 ①～⑨。
```

```task
把你的流程寫在筆記欄，然後回第 4 階段的 taskflow 模擬器對答案。
```
