module.exports = {
    MY_MASTER_ID: 'HIRO_QQX',              // 你的主要遊戲 ID
    WARP_BASE_COMMAND: '/warp HIRO_QQX_2', // 回基地的指令
    RTP_COMMAND: '/rtp',                   // 隨機傳送指令
    TELEPORT_WAIT_MS: 7000,                // 傳送後等待區塊載入的緩衝

    // 告示牌需同時包含擁有者與關鍵字，才會被視為對應的箱子
    SIGN_OWNER: 'HIRO_NAGA',
    STORAGE_SIGN_KEYWORD: '倉儲區',
    SUPPLY_SIGN_KEYWORD: '裝備區',

    // 小黑窗顯示哪些聊天訊息：
    //   'all'     全部（確認訊息格式時用，公頻多時會洗版）
    //   'related' 只顯示含主人 ID 或 BOT 名稱的訊息
    //   'off'     不顯示
    CHAT_LOG: 'all',

    // 斷線重連：每次失敗延遲加倍，直到上限
    RECONNECT_BASE_DELAY_MS: 15000,
    RECONNECT_MAX_DELAY_MS: 300000,

    BOT_OPTIONS: {
        host: 'mcfallout.net', // 台灣主站；日本節點為 jp.mcfallout.net
        port: 25565,
        username: 'HIRO_NAGA',
        auth: 'microsoft',
        version: '1.20.4'
    }
};
