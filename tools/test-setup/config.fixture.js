// 測試用的固定設定（npm test 時由 useTestConfig.cjs 指定），不管這台電腦的 config.local.js 寫什麼，測試結果都一樣。
module.exports = {
    MY_MASTER_ID: 'HIRO_QQX',
    WARP_BASE_COMMAND: '/warp HIRO_QQX_2',
    SIGN_OWNER: 'HIRO_NAGA',
    TASK_PLACES: { digArea: '/warp HIRO_QQX_3', cobbleHome: '/homes stone', animalArea: '/warp HIRO_NAGA' },
    TOSS_WARP_COMMAND: '/warp HIRO_QQX',
    MAKE: { STATION_COMMANDS: [{ cmd: '/warp HIRO_QQX_2', wait: 7 }, { cmd: '/homes CRAFT', wait: 7 }] },
    BUILD: {
        LITEMATICA_CONFIG_DIR: '',
        MATERIAL_STATION: { warp: '/warp HIRO_QQX' },
        SITE_COMMANDS: [{ cmd: '/ts 97', wait: 10 }, { cmd: '/homes HIRO_NAGA', wait: 7 }]
    },
    BOTS: [{ id: 'main', username: 'HIRO_NAGA', autoStart: true }]
};
