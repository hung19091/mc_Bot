@echo off
title mc_Bot 控制台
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

echo [啟動] 打開 BOT 控制台（瀏覽器 http://127.0.0.1:8790/）...
echo        這個視窗是備用的小黑窗：BOT 的訊息一樣印在這裡。
echo        若要求微軟登入，控制台網頁和這裡都會顯示網址與代碼。
echo        關閉此視窗即可讓 BOT 下線。
echo.
node tools\panel\serve.mjs

echo [結束] 控制台已停止。
pause
