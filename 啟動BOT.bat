@echo off
title mc_Bot - 廢土伺服器
cd /d "%~dp0"

rem Turn off QuickEdit: a stray click in this window would freeze the BOT until right-click
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\disable-quickedit.ps1" >nul 2>nul

where node >nul 2>nul
if errorlevel 1 (
    echo [錯誤] 找不到 Node.js，請先到 https://nodejs.org 安裝 LTS 版本。
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo [準備] 第一次執行，正在安裝套件...
    call npm install
    if errorlevel 1 (
        echo [錯誤] 套件安裝失敗。
        pause
        exit /b 1
    )
)

echo [啟動] 正在登入廢土伺服器...
echo        若要求微軟登入，請依畫面網址與代碼完成驗證。
echo        關閉此視窗即可讓 BOT 下線。
echo.
node index.js

echo.
echo [結束] BOT 已停止。
pause
