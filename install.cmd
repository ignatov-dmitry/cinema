@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Установка зависимостей парсера ===

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не найден. Установите LTS с https://nodejs.org и запустите скрипт снова.
  pause
  exit /b 1
)

call npm install
if errorlevel 1 (
  echo [ОШИБКА] npm install завершился с ошибкой.
  pause
  exit /b 1
)

echo.
echo Готово. Запуск: run.cmd ^(разовая проверка^) или watch.cmd ^(постоянная^).
pause
