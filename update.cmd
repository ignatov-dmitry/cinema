@echo off
chcp 65001 >nul
cd /d "%~dp0"
node update.js
echo.
if not "%~1"=="--once" pause
