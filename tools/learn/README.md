# 專案互動教學網站

把一個專案做成循序漸進、可以打勾存檔的互動課程。程式片段直接讀自目前的原始碼，教材不會悄悄過期。

雙擊專案根目錄的 `learn(開啟教學網站).cmd`（或執行 `node tools/learn/serve.mjs`），瀏覽器會自動打開。
只需要 Node.js 22 以上，不用安裝套件；只接受本機連線。關掉那個黑色視窗就停止。

## 架構：通用引擎 + 專案課程

| 路徑 | 用途 | 屬於 |
|---|---|---|
| `serve.mjs` | 本機網站與存檔 | 引擎 |
| `content.mjs` | 解析教材、從目前的原始碼抽出程式片段 | 引擎 |
| `check.mjs` | 教材健康檢查 | 引擎 |
| `export.mjs` | 帶到另一個專案／更新引擎 | 引擎 |
| `web/` | 網頁畫面（`ui.js` 是模擬器可用的小工具） | 引擎 |
| `template/` | 新專案的課程範本 | 引擎 |
| [`WRITING.md`](WRITING.md) | **教材寫作風格與製作流程** | 引擎 |
| `course/course.mjs` | 標題、說明、連接埠、模擬器背後的規則、檢查設定 | 專案 |
| `course/widgets.mjs` | 互動模擬器的畫面 | 專案 |
| `course/lessons/*.md` | 教材（一個檔案 = 一個階段） | 專案 |
| `course/progress.json` | 學習進度：打勾、答錯次數、筆記、🚩（第一次操作後產生；想跨電腦同步就一起 commit） | 使用者的資料 |

引擎不放任何專案專屬的內容，`check.mjs` 會依 `course.mjs` 的 `engineForbidden` 檢查。

## 帶到另一個專案

```powershell
node tools/learn/export.mjs D:\path\to\project            # 第一次
node tools/learn/export.mjs D:\path\to\project --update   # 之後只更新引擎
```

不會覆蓋目標專案的 `course/`（教材與進度）。接著在新專案：

1. 改 `course/course.mjs`：標題、`coverage.dirs`（原始碼資料夾）、`engineForbidden`（專案名稱等）。
2. 照 [`WRITING.md`](WRITING.md) 寫 `course/lessons/`。可以直接請 Claude：「照 tools/learn/WRITING.md 幫這個專案寫教材」。
3. `node tools/learn/check.mjs`，再打開網站看過一遍。

## 改了程式之後

```powershell
node tools/learn/check.mjs
```

函式改名、檔案搬移會讓教材找不到引用，檢查會列出位置；新增但還沒教到的腳本也會提醒。
程式片段是即時抽出的，函式內容改了不用動教材，但**說明文字與測驗要自己（或請 Claude）更新**。

改了模擬器用到的規則或 `course.mjs` 後要重開網站；教材與 `widgets.mjs` 重新整理網頁即可。

## 教材格式

````markdown
% 第 9 階段　新主題

# my-lesson | 課程標題
> 一句話摘要 | 15

## 小節標題
說明文字。[[src/main.js]] 會變成「在 VS Code 打開」的連結。

```code
file: src/main.js
at: function main
note: 這段在做什麼。
```

```quiz
q: 問題？
- 錯的選項
* 對的選項
why: 解釋。
```

```task
動手做的內容。
```

```widget
模擬器名稱
```
````

- `at:` 抓整個函式／區塊（依縮排判斷，帶上前面的註解）；`from:`／`to:` 抓兩行之間；都不寫就是整個檔案。
- 機密檔（`.env`、`.secret.local`、金鑰憑證…）一律拒絕引用。
- 區塊內文要放一般的 ``` 範例時，外層用四個反引號。
- 打勾紀錄以「課程 id＋小節標題／題目文字／任務文字」辨認：調整順序不影響進度，改了文字那一項會變回未完成。
