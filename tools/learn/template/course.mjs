// 這個專案的教學網站設定。引擎（上一層資料夾）是通用的，專案專屬的東西都寫在 course/ 裡。

export default {
  title: "專案學院",
  subtitle: "跟著課程一步步掌握這個專案。程式片段直接讀自目前的原始碼。",
  // port: 8765,  // 不寫就依專案路徑自動決定

  // 提醒「還沒有任何一堂課提到」的腳本。改成這個專案的原始碼資料夾，例如 ["src"]。
  coverage: { dirs: [], pattern: /\.(gd|js|ts|py)$/, skip: ["node_modules", ".godot"] },

  // 通用引擎的程式不可以出現的字（專案名稱、原始碼資料夾…），check.mjs 檢查。
  engineForbidden: [],

  // 互動模擬器需要真正的專案規則時寫在這裡，網頁用 sim("名稱", 參數) 呼叫。
  // 例：async price({ count }) { const m = await import("../../../src/rules.js"); return m.price(count); }
  sims: {},
};
