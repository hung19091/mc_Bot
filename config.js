module.exports = {
    MY_MASTER_ID: 'HIRO_QQX',              // 你的主要遊戲 ID
    WARP_BASE_COMMAND: '/warp HIRO_QQX_2', // 回基地的指令
    RTP_COMMAND: '/rtp',                   // 隨機傳送指令
    TELEPORT_WAIT_MS: 7000,                // 傳送後等待區塊載入的緩衝
    MASTER_NOTIFY: false,                  // BOT 主動私訊主人（失敗提醒、上線、卡住跳過…）預設開不開；執行中私訊 notify 切換

    // 任務模式（任務內容設定在 tasks.js）
    TASK_AUTO_START: true,                 // true：程式啟動後第一次登入就自動進入任務模式（MASTER_NOTIFY 開著才私訊主人）；false：私訊 task 才開始
    TASK_HOME_COMMAND: '/warp HIRO_QQX_2', // 任務完成、發完獎後回家待命的指令
    SET_HOME_COMMAND: '/sethome',          // 私訊 sethome 時 BOT 送出的指令（後面接 home 名稱）
    HOME_COMMAND: '/homes',                 // 傳送到 home 的指令，回報時組成 tasks.js 可用的 cmd

    // 告示牌需同時包含擁有者與關鍵字，才會被視為對應的箱子
    SIGN_OWNER: 'HIRO_NAGA',
    STORAGE_SIGN_KEYWORD: '倉儲區',
    SUPPLY_SIGN_KEYWORD: '裝備區',
    TASK_SUPPLY_SIGN_KEYWORD: '釣竿飼料區', // 任務 take 步驟預設去拿東西的箱子（釣竿、飼料）

    // 小黑窗顯示哪些聊天訊息：
    //   'all'     全部（確認訊息格式時用，公頻多時會洗版）
    //   'related' 只顯示含主人 ID 或 BOT 名稱的訊息
    //   'off'     不顯示
    CHAT_LOG: 'related',

    // 斷線重連：每次失敗延遲加倍，直到上限
    RECONNECT_BASE_DELAY_MS: 15000,
    RECONNECT_MAX_DELAY_MS: 300000,

    BOT_OPTIONS: {
        host: 'jp.mcfallout.net', // 台灣主站：mcfallout.net
        port: 25565,
        username: 'HIRO_NAGA',
        auth: 'microsoft',
        version: '1.20.4'
    }
};
