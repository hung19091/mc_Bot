// 並行跑測試時先載入這個檔：把測試裡印的小黑窗訊息關掉。
// 原因：並行時每個測試檔是一個子程序，結果經由輸出傳回主程序；程式印的大量中文、emoji 訊息
// 在 Windows 上偶爾會把傳回去的資料弄亂，主程序報「Unable to deserialize cloned data」，隨機某個測試檔算失敗。
// 測試失敗想看訊息：npm run test:serial（串聯跑，訊息照常印出來）。
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = () => {};
}
