% 第 5 階段　走位、採收與選單

# goto | 走到指定的那一格
> 尋路、走不過去時的備案、站到正中央、轉向。 | 25

## goto 的完整流程
```code
file: src/task/movement.js
at: async function goToBlock
note: ① 太遠就判定傳送失敗 → ② 先檢查目標格能不能站 → ③ **先算完整條路線**，算得出來才走 → ④ 算不出來就改算「走到旁邊 2 格內」→ ⑤ 還是算不出來就**原地不動**並回報最接近的點 → ⑥ 到了旁邊才直走最後一段 → ⑦ 蹲著走到正中央。
```

## 為什麼要先算完再走
pathfinder 預設「邊算邊走」：還沒找到完整路線時，會先往**直線距離最接近目標的點**走。目標根本到不了的時候，那個點通常就是牆邊，看起來就像「只會走直線、不會繞牆」。

```code
file: src/task/movement.js
at: async function planAndWalk
note: 用 `getPathFromTo` 只計算不移動；每算一小段就讓出事件迴圈，避免卡住連線。結果不是 `success` 就不走，並回報最後能到的點，讓你決定中繼點要放哪。
```

```quiz
q: goto 前面的 /warp 打錯了，BOT 被傳到很遠的地方。會發生什麼？
- pathfinder 慢慢走過去
* 距離超過 100 格，直接報「前面的傳送可能沒成功」，1 分鐘後重試
- BOT 會自己 /warp
why: goto 只用來在傳送點附近走位。太遠的路 pathfinder 也算不出來，直接報位置比較好查。
```

## 座標填錯的常見情況
```code
file: src/task/movement.js
at: function checkStandable
note: goto 要填**腳站的那一格**。最常見的錯是填成 F3 的 Targeted Block（腳下的方塊），那一格是實心的，pathfinder 只會回「No path」。這裡先檢查，給看得懂的錯誤。
```

## 到不了那一格：先繞到旁邊，再直走
pathfinder 有時算不出「站到那一格」的路，例如樓梯上方有天花板（它把上樓梯當成「跳」，需要頭上多一格空間），或目標在裝置旁邊。

這時**不能直接直走**：直走只會朝目標推，中間有牆就卡死。所以先請 pathfinder 走到目標 2 格內，只有最後一小段才直走。

連「旁邊 2 格內」都算不出來，代表依 BOT 的移動規則（不准挖、不准疊方塊）根本走不到。這時要在 `tasks.js` 中間加一個 goto 當中繼點，讓 BOT 分段走。

```code
file: src/task/movement.js
at: async function walkStraightTo
note: 面向目標按住前進，樓梯和半磚由物理引擎自動踏上；連續 5 個 tick 幾乎沒前進就跳一下。
```

## 高低差：跳躍提升時往上跳 2 格
pathfinder 規劃路線時，往上一律只算 1 格；2 格高的台階只能繞路，繞不過去就算「走不到」。往下最多跳 4 格、掉進水裡不限，坑可以跑酷跳過去。

但真正在走的時候，要不要跳是用物理模擬決定的，而物理模擬有算跳躍提升。所以只要在**規劃時**多一種「往前一格、往上 2 格」的走法，執行的部分完全不用改。跳躍提升 II 最高跳 2.52 格、I 只有 1.84 格，所以要 II 以上才會用。效果中途過期、跳不上去的話，pathfinder 3.5 秒沒進展會自己重算路線，那時已經沒有這種走法了。

```code
file: src/task/pathMoves.js
at: getMoveJumpUp2(node, dir, neighbors)
note: 落腳處要是實心方塊；自己頭上、落腳處上方都要空 3 格，因為跳到最高點時頭會頂到 +4 格附近。
```

## 長按跳躍：讓伺服器知道按著哪些鍵
原版跳多高只看起跳那一下，按多久都一樣。但 1.21.3 以後，客戶端會用 player_input 封包把「現在按著哪些鍵」整組告訴伺服器，伺服器的插件就能做「要長按才跳得高」這種規則。1.20.4 沒有這個封包，伺服器永遠看不到 BOT 按著跳；mineflayer 用新版本連線時也只在蹲下時送、而且只帶蹲下那一個鍵。所以任何按鍵變動都補送一次完整狀態。

```code
file: src/core/playerInput.js
at: function installPlayerInputSync
note: 包住 bot.setControlState：先照原本的做，再把前後左右、跳、蹲、衝刺整組送出去；舊版本沒有這個封包就什麼都不做。
```

## 能飛就直接飛過去（goto）
伺服器准飛（例如在領地內開了領地飛行）時，goto 距離 8 格以上就改用飛的：先垂直升到一個高度，從那裡水平直飛到目標正上方，再垂直降落。高度從起點、終點較高的那個開始一格一格往上試，最多高 24 格，找第一個整條航道都不會撞到方塊的。

mineflayer 本身不記「伺服器准不准飛」，所以要自己監聽 player_abilities 封包。飛之前先告訴伺服器「我開始飛了」（跟玩家連按兩下空白鍵一樣），移動照原版飛行的物理：每 tick 按鍵加一點速度、再乘上空氣阻力（水平 0.91、垂直 0.6），快到時放開按鍵滑行停下，最快就是原版衝刺飛行（每秒約 21.8 格）。伺服器的防作弊會用原版物理預測玩家下一步在哪，一開始就全速飛的話會被拉回原位。飛到一半伺服器收回權限、或把 BOT 拉回原位，就立刻停下改用走的；找不到航道也一樣用走的。

```code
file: src/task/flight.js
at: function planFlight
note: 每隔 0.25 格檢查一次身體（寬 0.6、高 1.8）會不會碰到方塊；區塊沒載入也算不能飛。
```

## face：F3 的角度和程式的角度不一樣
| | 左右 0 度 | 左右增加方向 | 上下正值 |
|---|---|---|---|
| F3 畫面 | 朝南 | 往西轉 | 往下看 |
| mineflayer | 朝北 | 逆時針 | 往上看 |

```code
file: src/core/utils.js
at: function fromMinecraftAngles
```

```widget
angles
```

```quiz
q: tasks.js 寫 face: [90, 0]，BOT 會面向哪裡？
* 西方，平視
- 東方，平視
- 北方，往下看 90 度
why: face 用的是 F3 的角度：90 = 西。程式會換算成 mineflayer 的弧度。
```

# farm | 兩種採收
> 定點採一格，或在一片範圍裡找著採。 | 25

## 定點採收（farm）
骨粉流這類「固定一格一直長」的作物：站好、對準，長出來就採。

```code
file: src/task/farming.js
at: function startFarmingLoop
note: 每 0.2 秒看一次；`busy` 避免上一次還沒採完又下指令。被擠離站立點 2 格以上才走回去。
```

## 範圍採收（harvest）
歌萊果這種一大片、位置不固定的作物：在起點附近找，搆不到就走過去。

```code
file: src/task/harvest.js
at: function findTarget
note: 篩選：還在略過名單的不要 → 只要成熟的（mature）→ 長在 notOn 方塊上的不要。排序：**由高往低**，同高度由近到遠。
```

```code
file: src/task/harvest.js
at: function isMature
note: 方塊的 age 屬性到最大值才算成熟。屬性值是字串（例如 `'5'`），要先轉成數字再比。
```

## 被伺服器擋下怎麼辦
公共農田不准採根部和未成熟的部分，伺服器會把方塊放回去，**而且不會回報錯誤**。不檢查的話，BOT 會一直重採同一格。

```code
file: src/task/harvest.js
from: await withTimeout(bot.dig(current
to: harvested += 1;
note: 採完等 10 個 tick 再看一次：方塊還在就是被擋下，5 分鐘內不再採那一格。
```

## 定點採集（fixed）
有些農場是站在固定位置、一直採腳邊那幾格。加上 `fixed: true`：只採站著搆得到的、**不走動**，被擋下也只先換別格、約 1 秒後再試，不等 5 分鐘。通常搭配 `stay` 站好位置。

```code
file: src/task/harvest.js
at: function findTarget
note: fixed 時候選只留 reachable（搆得到的）；一格都搆不到就回傳 null，乾等，不會走過去。
```

## 原地合成（craft 單獨一步）
有些「合成物品時消耗 ○○」不用自己挖：站在機器出口，素材會自己送到身上（靠近就自動撿起）。`{ craft: 'polished_basalt' }` 單獨寫一步，就是每秒看一次背包，材料夠了就用 2×2 合成。前面用 `stay` 站好，被推開會踏回來。和 `dig` 寫在一起時則是邊挖邊合成。

```code
file: src/task/craft.js
at: async function craftLoop
```

實際跑的時候，mineflayer 內建的 `bot.craft` 一直「合成逾時」：它每點一下合成格都要等伺服器回傳結果格，但配方還沒擺完時結果格沒變（空→空），這台伺服器就不回傳，於是卡住。所以改成自己點：每一下最多等 0.15 秒就繼續，擺完才等結果格出現，再 Shift 點收進背包。

```code
file: src/task/inventoryCraft.js
at: async function craftInInventory
note: 開始前先把合成格裡上次失敗留下的東西收回背包；結果格一直沒出現也會收回，不會讓材料卡在合成格裡。一次做一批：每格放一樣多（最多一組 64），Shift 點結果格就連做那麼多份；背包有四組時直接整組放進去，最快。
```

### 撿滿再離開去合成（whenFull、away）
素材流得很快時，邊流進來邊合成會出問題：背包塞滿鵝卵石，做好的熔爐沒地方放，合成格的東西也收不回背包，於是一直失敗。`{ craft: 'furnace', whenFull: true, away: '/back' }` 改成：先站著撿到背包全滿（或身上材料已經夠側邊欄任務還差的量，例如「消耗 玄武岩 0 / 256」身上有 256 個玄武岩就出發，不用等滿；每秒檢查一次，背包本來就滿也會馬上出發），送 `/back` 離開出料口（回到上一個傳送前的位置），在那裡合成到材料用完，再送一次 `/back` 回來繼續撿。離開的時候會暫停 stay 的「被推開就踏回去」，不然它會想走回很遠的定點。去、回要用不同指令時加 `back`：`away: '/warp HIRO_QQX_2', back: '/back'` 是傳送回基地合成，合成完 `/back` 回到出料口（沒寫 back 就去、回都送 away，回基地合成完會留在基地）。

```code
file: src/task/craft.js
at: async function craftLoop
note: 離開去合成卻一份都沒做出來，就等 60 秒再試，免得一直 /back 來回。
```

### 3×3 配方：隨身工作台
熔爐這種 3×3 配方背包放不下。廢土手上拿著工作台、蹲下（Shift）按左鍵，就會打開工作台視窗，不用放出來。所以任務開頭先用 take 從裝備區借一把工作台；身上有工作台、配方又要 3×3 時，`craftAll` 就打開隨身工作台，在 3×3 的格子一批一批做，做到材料不夠才關掉視窗。

左鍵要對著空氣才算，對著方塊會變成開始挖那一格。所以打開前先找一個 5 格內看不到方塊的方向（正上方、四個水平方向、斜上方輪流試），揮完再轉回原本的方向。

工作台的合成格不能用背包那一套。實測時合成格擺成 33/39/33/64/64/空/空/空：mineflayer 每點一下都先在本地「預測」結果，點太快時預測跟伺服器對不上，伺服器就把整個視窗重送一次，蓋掉本地預測，接下來照錯的資料點。背包 2×2 那套玄武岩實測成功，所以兩邊分成兩個檔案，改工作台不會動到背包那套。

工作台改成「伺服器說了算」：直接送點擊封包、不在本地預測，每做完一段就向伺服器要一次完整的視窗內容（`_syncWindow`）再決定下一步。擺材料用原版的拖曳平均分配：拿起一疊、按著左鍵劃過要放的格子，伺服器自己把那疊平均分好；分不均的零頭再用右鍵補。

```code
file: src/task/tableCraft.js
at: async function spreadIngredient
note: 一疊夠每格分到至少 1 個就拖曳（伺服器平均分），零頭用右鍵補；每段做完都跟伺服器對一次。
```

「跟伺服器對一次」也有陷阱：送一個版本號（stateId）不可能對的點擊，伺服器就會回完整的視窗內容。但 mineflayer 把最新的版本號藏在內部，點擊一直帶錯的版本號，伺服器每收到一下點擊都會回一份完整內容。只等「第一份」回來的話，拿到的可能是點到一半的樣子（實測：游標拿著 64 個、背包 0 個，結果一直誤判）。所以自己記版本號，而且要等視窗封包安靜 0.3 秒，才用最後收到的那份。

```code
file: src/task/tableCraft.js
at: async function syncWindow
note: 伺服器照順序處理封包，安靜下來時最後收到的那份，一定是前面所有點擊都做完之後的狀態。
```

```code
file: src/task/portableTable.js
at: async function openPortableTable
note: 視窗開著時 mineflayer 不更新 bot.inventory，材料要看視窗裡的背包格（10–45）；關視窗時才會抄回 bot.inventory。
```

拿工作台也不能用 mineflayer 的 `bot.equip`：工作台不在快捷欄時，它會先切快捷欄、再點背包把工作台搬過去，每點一下都等伺服器回應。這台伺服器有時不回，就卡到逾時，結果快捷欄切過去了、工作台卻沒搬過來，手上拿的是別的東西，揮手也打不開工作台。所以改成自己點，最後確認手上真的是工作台；剪刀這類指定工具也用同一個。

```code
file: src/task/equipItem.js
at: async function equipToHand
note: 快捷欄有空格就放空格，滿了就換掉目前那格，換下來的放回原位；本地對不上時跟伺服器重新對一次再確認。
```

## 右鍵採果實（rightClick）
甜莓叢、螢光莓藤不用挖：右鍵就會掉果實，植物留著繼續長。harvest 加上 `rightClick: true` 就改成右鍵，而且只挑「現在有果實」的那幾格；採完果實還在，就當成被擋下，先換別格。

## 指定工具（tool）
挖之前 BOT 會自動換「挖最快」的工具，但藤蔓（`vine`）要剪刀剪才會掉落，自動挑會挑到斧頭。harvest 加上 `tool: 'shears'` 就固定拿剪刀；身上沒有就停下不採（採了也沒東西），並從第一步重來，開頭的 take 會再去借一把；5 分鐘內又沒了就關掉任務模式私訊主人。走過去時先花最多 3 秒把整條路線算完才走，不會貼著牆一直撞；終點是「伸手搆得到」而不是貼到旁邊（`GoalReach`），歌萊株長得高、彼此擋住也有位置可站。3 秒內算不出完整路線，就改回邊算邊走往目標靠近，不會在原地乾等。任務開頭用 take 從裝備區借剪刀，抽獎發完會自動還回去。

```code
file: src/task/harvest.js
at: function hasFruit
note: 螢光莓藤看 berries 屬性；甜莓叢 age 2 以上就有果實。手上拿骨粉時右鍵會變成催熟，所以 pickFruit 會先把骨粉收起來。
```

## 破壞方塊（dig）：挖終界石、邊挖邊合成（maxDepth、craft、rtp）
「收穫」和「破壞方塊」是兩個步驟：`harvest` 收農作物，`dig` 挖到處都有的方塊。兩個共用 harvest.js 的找方塊、走過去、挖的引擎，但設定分開，tasks.js 檢查時會擋下混用（例如 harvest 加 rtp）：農田不會到處都有，收穫途中 rtp 只會跑到沒農田的地方。

```code
file: src/task/dig.js
at: function startDigLoop
```

「破壞 終界石」要 /rtp 到終界外島挖地表。外島腳下就是虛空，所以引擎**永遠不挖自己踩著的方塊**；再加上 `maxDepth: 1` 只挖到腳下一層深，不會越挖越深把自己困在坑裡。挖之前會用 pathfinder 的 `bestHarvestTool` 自動換上十字鎬。

```code
file: src/task/harvest.js
at: function isUnderFeet
note: BOT 身體寬 0.6，站在格線上時同時踩著兩到四格，這些都不能挖。
```

「合成物品時消耗 終界石」多了 `craft: 'end_stone_bricks'`：每挖完一格就撿附近的掉落物，湊滿 4 個終界石就用背包的 2×2 合成格做成終界石磚。

```code
file: src/task/harvest.js
at: async function craftAll
note: recipesFor 的第四個參數傳 null 代表不用工作台；材料不夠時回傳空陣列，就停手。
```

鎬子挖壞了怎麼辦？地獄石、終界石徒手挖得掉，但**慢很多而且不會掉東西**。所以 dig 每挖一格前都檢查身上還有沒有「採得到」這個方塊的工具；沒有就停下、對 bot 發出 `taskNeedsTool` 事件。任務模式收到後把這次嘗試作廢，回基地從裝備區補鎬子（和挖土模式同一套補給），再從規則第一步重來。補不到、或補完 5 分鐘內又缺，就關掉任務模式私訊你。

```code
file: src/task/harvest.js
at: function hasHarvestTool
```

```code
file: src/task/taskManager.js
at: async function resupplyTools
```

dig 再加上 `rtp: true`：附近 30 秒找不到可挖的，或連續 5 次走不到／挖失敗／被擋下，就自動 `/rtp` 換地方。兩次 rtp 至少隔 30 秒，連續失敗到上限但還沒到時間就先停手等，不再一格一格試；傳送後位置沒動（rtp 冷卻中）就留在原地，下次間隔到了再試。

```code
file: src/task/harvest.js
at: async function randomTeleport
note: 用「位置有沒有移動超過 8 格」判斷傳送成功，成功才把搜尋中心換成新位置並清空略過名單。
```

```quiz
q: 為什麼歌萊要由高往低採？
* 從低處採會連帶弄掉上面還沒成熟的部分，公共農田會擋下
- 高處的歌萊果比較值錢
- pathfinder 只能往下走
why: 歌萊是一整株長上去的，下面的莖斷了上面會一起掉。
```

```quiz
q: 想在另一個公共農田採甘蔗，但最底下那格不能採。tasks.js 要怎麼寫？
* { harvest: ['sugar_cane'], notOn: ['sand', 'dirt', 'grass_block'] }（依實際底下的方塊）
- { harvest: ['sugar_cane'], mature: true }
- { farm: 'sugar_cane' }
why: notOn 擋掉「長在這些方塊上」的那一格，也就是最底下那節。甘蔗的 age 只是生長計時器，mature 擋不住最底下那節。
```

## 骨粉催熟（bonemeal）
有些任務要「使用」東西而不是「採」：站在定點，拿骨粉右鍵附近的樹苗（`bonemeal: true`）或指定方塊（例如 `bonemeal: ['sweet_berry_bush']`）。骨粉可以由定點的裝置噴給 BOT，也可以先用 take 從箱子拿（`count: 'task'` 一次拿夠）。

```code
file: src/task/bonemeal.js
at: function findBonemealTarget
note: **只挑站著就點得到的**，還能長的優先；長滿的甜莓叢排最後（骨粉右鍵長滿的甜莓叢會變成採收，採完退回小叢又能催熟）。斜對角的樹苗也直接從定點右鍵，不會為了找樹苗走開：踏板只在踩著時作用。只要離開 goto 的那一格（被推、被長出來的樹擠開…）就立刻直接踏回去，並在小黑窗印出離開時的位置和上一個動作。
```

骨粉用完時不會原地乾等：先回 take 拿過骨粉的箱子補，那個箱子沒了就翻定點 8 格內其他箱子／木桶，拿到就踏回定點繼續。拿的數量照任務還差多少；背包滿了就能拿多少拿多少，用掉騰出空位再補。翻過沒骨粉的箱子 5 分鐘內不再翻，全部都沒有才等 30 秒再找一輪。補來的骨粉任務結束後一起歸還。

```code
file: src/task/bonemeal.js
at: async function refillBoneMeal
```

這個任務的規則多了 `storeAfter: true`：做完不回家，而是回基地把任務拿到的東西存進倉儲箱，存完在基地待命，**不會開始挖土**。同一個存倉動作也能當步驟用：`{ store: true }`，放在最前面就是「先清背包再出發」。

```code
file: src/task/store.js
at: async function storeAtBase
```

```quiz
q: 骨粉催熟進行中，BOT 身上的骨粉用完了，會怎樣？
- 原地等，有骨粉後繼續
* 先回 take 的箱子補，沒有再翻附近其他箱子，拿到就踏回定點
- 判定步驟失敗，1 分鐘後重來
why: refillBoneMeal 先翻拿過骨粉的箱子，再翻定點 8 格內的箱子／木桶；全都沒有才等 30 秒再找。
```

## 定點站立（stay）
有些任務只要人站在機器旁邊，機器自己會跑（例如需要玩家在附近才運作的自動農場）。`stay` 跟 goto 一樣走過去站好，之後什麼都不做，直到任務結束。

```code
file: src/task/stand.js
at: async function standLoop
note: 每秒檢查一次還在不在那一格；被推開就直接踏回去，並轉回 face 寫的方向。跟 goto 的差別：goto 走到就算完成，被推走也不管。
```

## 定點擊殺（attack）
擊殺任務通常配合怪物塔：站在擊殺點，怪物會被送到面前。BOT 不追怪，只打攻擊距離內的。攻擊距離跟原版一樣，從眼睛量到怪物**碰撞箱最近的一點**（不是身體中心；以前量中心，比原版短了約半個身寬，怪擠在旁邊常被當成打不到）。預設 2.9 格：原版玩家最遠 3 格，留 0.1 格給「量完到揮下去」之間怪物移動。伺服器本身容許到 3＋1 格，防作弊插件通常抓 3 格多一點，所以 2.9 兩邊都安全。

```code
file: src/task/attack.js
at: function eyeDistance
```


```code
file: src/task/attack.js
at: function findAttackTarget
note: 優先打 `attack` 裡寫出來的怪物，不在名單裡的再近也先不打。
```

**超過 5 秒沒看到目標，先清雜怪**：打得到的其他敵對生物（殭屍、骷髏、苦力怕、史萊姆…）先打掉，讓目標怪有空間、有名額生成（實測：雜魚擠成一坨，沉屍一直沒生成）。目標一出現馬上改打目標。殭屍化豬布林、豬布林、終界使者（被打會整群反擊）和伏守者、凋零這類打不贏的，永遠不主動打；動物、村民、玩家也不打。每 30 秒的回報會列出附近 8 格內有哪些生物、幾隻打得到（目標標 🎯），看得出是沒怪、還是怪在打不到的地方。

一次只打一隻：劍每揮一下要等冷卻才有全傷害，同一瞬間打好幾隻（範圍攻擊）第二隻起傷害只剩一點點；擠成一坨時，用劍在地上滿冷卻揮擊本身就會掃到旁邊的怪（橫掃）。

```code
file: src/task/attack.js
at: function isJunkMob
```

```quiz
q: 擊殺點旁邊同時有一隻掠奪者（2 格）和一隻殭屍化豬布林（1 格），規則寫 { attack: ['pillager'] }。BOT 會打哪一隻？
* 只打掠奪者
- 先打比較近的殭屍化豬布林
- 兩隻輪流打
why: findAttackTarget 先用名單過濾，再挑最近的。殭屍化豬布林也不算雜怪（被打會整群反擊），就算沒看到掠奪者也不會打牠。
```

## 釣魚（fish）
站在釣魚點、面向水面，一直拋竿。魚上鉤有兩道判斷，先到先收竿：mineflayer 的 `bot.fish()` 看浮標旁邊有沒有冒出水花粒子；另一道看浮標實體的 `biting` 欄位，魚咬鉤時伺服器會把它設成 true，伺服器關掉粒子也看得到。

```code
file: src/task/fishing.js
at: async function castOnce
note: 拋出去 60 秒沒動靜就收竿重拋。最常見的原因是 **face 角度不對**，浮標掛在方塊上、沒落進水裡。
```

```quiz
q: 小黑窗一直出現「拋出去太久沒動靜，收竿重拋」，最先該檢查什麼？
* goto 的 face 角度，浮標有沒有落進水裡
- 釣竿是不是快壞了
- 任務是不是已經結束
why: 浮標落在水裡，原版最慢約 30 秒就會上鉤；超過 60 秒多半是浮標根本沒碰到水。
```

## 繁殖（breed）
站在圍欄旁，拿食物餵搆得到的成年動物，一次餵同種兩隻。伺服器不會告訴 BOT 哪隻還在冷卻，所以 BOT 自己記：餵過的 5 分鐘內不再餵。

```code
file: src/task/breeding.js
at: function findBreedingPair
note: 幼年的不餵（看實體資料的 baby 欄位）。數量最多的動物優先，比較容易一直湊到一對。附近有動物但身上沒有牠們的食物時，私訊主人缺什麼。
```

餵的時候不能只「以為」餵到了：換食物用自己點的 `equipToHand` 並確認手上真的是食物（`bot.equip` 伺服器沒回應時會切了快捷欄卻沒把食物搬過來），右鍵照一般玩家先送「點在身上哪裡」再送「互動」，最後要等到伺服器送來動物**冒愛心**（entity_status 18）才算餵成功。小黑窗每分鐘回報「餵成幾對、冒愛心幾隻、餵了沒反應幾次」。

```code
file: src/task/breeding.js
at: async function feed
note: 沒冒愛心就丟出原因：食物數量有沒有少、手上拿什麼、距離多遠。正在冷卻的動物餵了也不會冒愛心，所以這種失敗每 30 秒只印一次詳細原因。
```

## 繁殖巡邏（breed + path）
動物排成長長的兩排時，站定點餵不到全部。加上 `path: [[起點], [終點]]`：BOT 先尋路到起點，之後沿著路線**直走**來回，每 3 格停一站，把左右搆得到的成年動物一對一對餵完再往下走，走到底就掉頭。直走被擋住才改用尋路，還是過不去就提早掉頭。

```code
file: src/task/breeding.js
at: function patrolStops
note: 把路線切成一站一站（每段每 3 格一站，含頭尾），座標四捨五入成整數格。
```

```code
file: src/task/breeding.js
at: async function patrolLoop
```

## 向箱子借東西（take）
釣竿、飼料不用一直放在 BOT 身上：任務點旁邊擺一個箱子，掛上寫著「HIRO_NAGA 釣竿飼料區」的告示牌，`take` 步驟就會找到它、開箱拿，任務結束後放回同一個箱子。找告示牌和挖土的存倉、補給共用同一套 `findSignChest`。

```code
file: src/task/borrow.js
at: async function returnToChests
note: 拿的時候記下「哪個箱子、拿了哪些物品、之前用哪個 /warp 過去」，歸還時只放回這些物品；人已經被傳走（例如拿完劍去打怪）就先用同一個 /warp 回去。`first` 只拿清單裡箱子有的第一種，`optional` 沒有就不拿，用掉的（釣到壞掉的釣竿、餵掉的小麥）就算了。歸還等抽獎發完才做，傳送走不會錯過抽獎訊息。
```

公共箱子有時開箱會先跳出「是否同意規章」的畫面。開箱時只要看到視窗上半部有綠色旗幟，就點它同意、關掉畫面再重開一次箱子；最多試兩輪，還是規章畫面就算開箱失敗。存倉、補給、take 都用同一個開箱函式，所以都會自動處理。

```code
file: src/mining/signChest.js
at: async function acceptRules
note: 規章畫面整個印到小黑窗（和 click 步驟同一種格式）。點完不管伺服器有沒有自己打開箱子，都關掉重開：伺服器自己開的視窗不能拿取或存放。
```

```quiz
q: 圍欄裡有 4 頭成年牛，BOT 身上有小麥。過了 5 分鐘，最多大約會生幾隻小牛？
* 2 隻
- 4 隻
- 很多隻，BOT 會一直餵
why: 一對生一隻，4 頭剛好兩對；生完 5 分鐘內不能再繁殖。想生得快，圍欄要放更多成年動物。
```

# window | 選單視窗與 click 步驟
> 指令跳出 GUI 時，怎麼看、怎麼點。 | 15

## 照任務需要的數量拿（count: 'task'）
「合成物品時消耗 鵝卵石 0 / 256」這種任務，材料可以直接從自己的箱子拿：`{ take: ['cobblestone'], sign: '鵝卵石', count: 'task' }` 會讀側邊欄的進度，算出還差多少（256 − 0），扣掉身上已經有的，再補成整組 64 個來拿。多拿的跟其他借來的東西一樣，抽獎發完會還回箱子。

任務進度跟用掉的數量不是 1 比 1 時加 `per`：繁殖一胎要餵 2 個小麥，餵到冷卻中或到上限的羊也會吃掉，所以寫 `{ take: ['wheat'], count: 'task', per: 4 }`，24 隻 × 4 = 96，補成整組拿 128 個。沒寫 count 的 take 會把箱子裡的全部拿走（以前繁殖就這樣拿了一千多個小麥）。

拿到一半背包滿了，伺服器會回「destination full」錯誤，但其實已經拿到一部分；BOT 看身上實際多了什麼來記帳，結束後一樣還回去。

```code
file: src/task/steps.js
at: function countForTask
note: 讀不到側邊欄的進度就讓這一步失敗（1 分鐘後重來），不會亂拿整箱。私訊 test 試跑時側邊欄沒有這個任務，所以不讀，一律拿 256 個（`TEST_TASK_COUNT`）。
```

## 自動合成（make）
私訊或控制台打 `make 中繼器 256`（不寫數量就做到材料用完），收到的那個 BOT 會停下手邊的事，先看附近 16 格有沒有「HIRO_NAGA 合成區」告示牌，有就開工，沒有就依序送 `/warp HIRO_QQX_2`、`/homes CRAFT` 傳送到合成區（config.js 的 `MAKE.STATION_COMMANDS`），再一輪一輪做：從告示牌寫著「石頭／紅石／木棒」的箱子拿材料（合成區已經用「HIRO_NAGA 合成區」認過，箱子上的告示牌只要有材料名稱就好） → 背包 2×2 做紅石火把 → 直接點合成區放的工作台 3×3 做中繼器（合成區沒放工作台才用手上的隨身工作台；任務照舊用隨身工作台） → 放進「成品」箱子。做完把剩的材料放回去；原本在任務模式的話接著做任務。

合成一批會把放得下的材料都用掉，所以每輪先算好「這輪做幾個」，只拿剛好的量；身上木棒太多會多做火把、把中繼器要的紅石吃掉，所以多的木棒先放回去。

```code
file: src/make/makeItem.js
at: function makeRound
note: 一輪：算這輪做幾個（背包空間、每輪上限）→ 放回多的木棒 → 補材料和工作台 → 合成 → 放成品箱。材料不夠就照拿到的量少做。
```

### 合成任意物品
中繼器以外的物品（`make 儲物箱 64`、`make chest`，打中文全名或英文 ID，名稱不完整時會列出符合的讓你挑）照遊戲配方做一步合成：BOT 到合成區後先掃描每塊貼在箱子上的告示牌，告示牌寫物品中文全名或英文 ID 就當作那種材料的箱子。配方有好幾種做法（例如儲物箱用哪種木材都行）就挑材料都有箱子的那種；都湊不齊就回覆「每次合成要什麼、合成區缺什麼、現在有什麼」，不開工。

```code
file: src/make/makeItem.js
at: function prepareGeneric
note: 每輪都重新掃描，挑一種材料齊全的做法，組成跟中繼器一樣用法的配方（plan 算做 n 個要多少材料、chests 是掃描到的箱子），後面拿材料、合成、放成品都共用。
```

## 把視窗印出來
廢土很多指令會打開箱子樣式的選單。物品名稱和說明在 1.20.4 是「文字元件」（JSON 或 NBT），要先轉成純文字。

```code
file: src/core/windowText.js
at: function chatToText
```

```code
file: src/core/windowText.js
at: function logWindow
note: 任務步驟執行期間只要跳出視窗，小黑窗就會印出每一格：槽號、名稱、數量、說明。照著寫 click 步驟。
```

## 點一格
```code
file: src/task/steps.js
at: async function clickWindowItem
note: `click` 寫數字就點那個槽；寫文字就點名稱或說明包含那段字的第一格。
```

```quiz
q: tasks.js 寫 { click: '傳送' }，視窗裡第 11 格名稱是「傳送點」，第 13 格說明寫「點擊傳送」。會點哪一格？
* 第 11 格
- 第 13 格
- 兩格都點
why: 用 find 找第一個名稱或說明包含「傳送」的格子，槽號小的先被找到。
```
