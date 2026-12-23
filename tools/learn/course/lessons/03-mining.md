% 第 3 階段　挖土模式：狀態機

# fsm | 規則表決定下一步
> 每 0.5 秒問一次「現在最該做什麼」。 | 25

## 一張優先度表
挖土模式不是一條寫死的流程，而是一張**規則表**：每條規則有「條件」和「要做的事」，**優先度高的先檢查，第一個成立的就執行**。

```code
file: src/mining/fsm.js
from: const rules = [
to: ].sort
note: Mine 的條件永遠是 true，所以其他都不成立時就挖土。受傷（100）比什麼都優先。
```

```widget
fsm
```

```quiz
q: 背包滿了、牛排只剩 5 塊、人在野外。這一輪會做什麼？
- InventoryStorage：回去存倉
* Supply：回去補給
- Mine：繼續挖
why: Supply（70）比 InventoryStorage（60）優先。牛排少於 steakMinToStart（20）就算缺補給。
```

## 選規則與執行
```code
file: src/mining/fsm.js
at: function pickRule
note: 條件函式出錯只印警告、繼續看下一條，不會讓整個循環掛掉。
```

```code
file: src/mining/fsm.js
at: async function tickStateMachine
note: `isTicking` 防止上一輪還沒做完（例如正在走路）又開始下一輪。
```

## 中途打斷
受傷時，正在進行的挖掘可能還要好幾秒。`installBotSensors` 監聽血量，一掉血就取消目前的動作，讓 Escape 在下一輪接手。

```code
file: src/mining/fsm.js
at: function installBotSensors
note: 用 WeakSet 記住「這個 bot 已經裝過」：斷線重連會換新的 bot，新 bot 要重裝，同一個 bot 不能重複裝。
```

```quiz
q: 為什麼 health 事件裡只在 Mine 狀態才 cancelCurrentAction？
* 挖土時的走路／挖掘可能要好幾秒，要立刻停；其他狀態做完後，下一輪 Escape 自然會接手
- 其他狀態不會受傷
- cancelCurrentAction 只能在 Mine 狀態呼叫
why: damageDetected 不管在哪個狀態都會設成 true，Escape（優先度 100）下一輪一定會被選到；只有採礦需要提早中斷，才不會多等好幾秒。
```

# mine | 挖泥土與換地點
> 找泥土、走過去、挖，挖不到就 /rtp。 | 20

## 一步只挖一格
```code
file: src/mining/mining.js
at: function collectNearbyDirtTargets
note: 只挑高度差在 -2.5～+1.5 之間的泥土（太高太低走不到），由近到遠取前 4 個。
```

```code
file: src/mining/mining.js
at: async function runMineStep
note: mining.js **不直接改 FSM 的狀態**，而是透過 `runtime.state` 的回呼回報（例如 `setTargetCount`、`setIsInWild`）。要不要 /rtp 由 FSM 決定。
```

## 什麼時候換地點
```code
file: src/mining/fsm.js
at: function shouldRtpForMiningStuck
note: 兩種情況會 /rtp：站著不動而且上一輪找不到泥土（立刻換）；或是站著不動超過 20 秒（發呆）。有移動 1.5 格以上就重新計時。
```

```quiz
q: BOT 在野外，附近有泥土但每次都挖失敗（例如被別人的領地擋住），會怎樣？
- 永遠卡在原地
* 連續失敗 8 次後 mining.js 回報 setIsInWild(false)，FSM 下一輪 EnsureWild 再 /rtp
- 馬上私訊主人
why: maxCollectErrorsBeforeRtp = 8。mining.js 只回報「不在野外了」，真正的傳送由 FSM 的 EnsureWild 規則做。
```

# chest | 告示牌箱子：存倉與補給
> 找寫著關鍵字的告示牌，用它旁邊的箱子。 | 25

## 用告示牌找箱子
基地的箱子不寫座標，而是在箱子旁邊放一塊告示牌，寫上擁有者（`SIGN_OWNER`）和關鍵字（`倉儲區`／`裝備區`）。箱子搬家只要連告示牌一起搬。

```code
file: src/mining/signChest.js
at: function findSignChest
note: 告示牌要**同時**包含擁有者和關鍵字，避免用到別人的箱子。找到告示牌卻沒有相鄰箱子時，回報的原因不一樣，方便你判斷。
```

## 開箱 → 操作 → 驗證，不對就重來
伺服器有時會忽略點擊，而且不回報錯誤。所以每次操作完都要**確認背包真的變了**。

```code
file: src/mining/signChest.js
at: async function runChestTransaction
note: `work` 做事、`isDone` 驗證。`work` 回傳字串代表「重試也沒用」（例如箱子沒貨、箱子滿了），立刻停止。
```

## 補給要拿什麼
```code
file: src/core/items.js
from: const SUPPLY_REQUIREMENTS
to: };
```

```code
file: src/mining/supplies.js
at: async function withdrawMissingSupplies
note: 缺什麼拿什麼；牛排補到 64。箱子裡沒有的東西會列在回報裡請你補貨。
```

## 存倉：保留工具和牛排
```code
file: src/core/items.js
at: function isProtectedItem
```

```code
file: src/mining/storage.js
at: async function depositStorableItems
note: 一件都存不進去才判定「倉儲箱已滿」；存進一部分只會提醒，背包不再是滿的就繼續工作。
```

倉儲箱真的沒空格、背包也滿了（剩 2 格以內也算：之後拿個工作台就沒位子了）時，BOT 會傳送到 `/warp HIRO_QQX` 丟掉雜物、再 `/back` 回來，只留必要物資與貴重物品：工具、武器、鑽石以上的盔甲、牛排、釣竿、剪刀、工作台、界伏盒、不死圖騰、鞘翅、鑽石、獄髓、綠寶石、附魔書，以及任何有附魔的東西。但怪物掉的廢裝（皮、鐵、金、鎖鏈盔甲）有附魔也丟；身上穿著的不在背包裡，不會被丟。丟完會私訊你丟了什麼、留了什麼，並提醒清倉儲箱。要多留什麼，加進 `KEEP_ITEM_NAMES`。

```code
file: src/core/items.js
at: function isKeepItem
```

```code
file: src/mining/storage.js
at: async function discardJunk
note: 「倉儲箱全滿」看的是存完後箱子那部分還有沒有空格（chestHasEmptySlot），不是猜的；有空格、或身上還有空位都不會丟。
```

回裝備區補鎬子、鏟子、牛排時，背包空格不夠也拿不到（伺服器回「Unable to withdraw, Bot inventory is full」）。所以補給開箱前先算要幾格（缺的工具各 1 格，牛排放不進現有那疊再 1 格），不夠就只丟剛好夠的雜物，數量少的那疊先丟，不會全部丟光。丟之前先 `/warp HIRO_QQX` 到別的地方，往上斜丟（前面是牆就轉 45 度找空曠的方向），丟完 `/back` 回裝備區開箱，基地不會被弄亂，也不會又撿回來。`/back` 沒回到原處，就改用回基地的 warp。挖礦和任務模式的補給都走這裡；倉儲箱全滿時、原地合成背包滿了又沒材料時，也是同一套（合成要用的材料不丟）。要換丟東西的地方，改 `TOSS_TRIP_CONFIG.tossWarp`。

```code
file: src/mining/storage.js
at: async function tossJunkElsewhere
```

```code
file: src/mining/storage.js
at: async function makeRoomByTossing
```

左手（副手，背包視窗第 45 格）不算在 `bot.inventory.items()` 裡，開箱子時的視窗也看不到它，所以存倉前要先把左手的東西移回背包空格。背包滿了移不了，就先存一輪、空出位子再移再存。核心物資（工具、牛排、釣竿）在左手也一樣移回背包：補給檢查、挑工具都只看背包，鎬子留在左手會被當成「沒有鎬子」。回到背包後，存倉照樣保留它們。

```code
file: src/mining/storage.js
at: async function moveOffhandToInventory
note: 自己點兩下（拿起左手 → 放到空格），每下最多等 0.15 秒，最後跟伺服器對一次；不用 bot.unequip，它等伺服器回應會卡住。
```

```quiz
q: 裝備箱沒有十字鎬了。BOT 補給時會怎樣？
- 一直重試直到有貨
* work 回傳「裝備箱沒有十字鎬了…」，不再重試，私訊你並停工
- 不拿十字鎬直接出發
why: 箱子沒貨不是重試能解決的，所以用回傳字串的方式立刻中止，FSM 收到補給失敗就 failAndStop。
```

````task
在 [[src/core/items.js]] 找到 `INVENTORY_FULL_EMPTY_SLOTS`。用自己的話在筆記欄寫下：如果把它從 2 改成 0，BOT 會在什麼時候才回去存倉？可能有什麼壞處？（不用真的改）
````
