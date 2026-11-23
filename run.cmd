@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] Node.js не найден. Установите его с https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules (
  echo Пакеты не установлены, устанавливаю...
  call npm install
  if errorlevel 1 (
    echo [ОШИБКА] npm install завершился с ошибкой.
    pause
    exit /b 1
  )
)

node parser.js %*
if "%1"=="" if not "%NOPAUSE%"=="1" pause
