@echo off
cd /d "%~dp0"
node tools\learn\serve.mjs
if errorlevel 1 pause
