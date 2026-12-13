// 互動模擬器。教材用 ```widget 名稱``` 放進課程。
// 每個模擬器：名稱(box, { el, button, number, check, stepper, sim })。

export default {
  example(box, { stepper }) {
    stepper(box, [
      ["① 使用者做了什麼", "把這個專案最重要的一條流程拆成幾步。"],
      ["② 程式怎麼處理", "每一步寫出負責的檔案與函式。"],
      ["③ 畫面怎麼更新", "最後回到使用者看得到的結果。"],
    ]);
  },
};
