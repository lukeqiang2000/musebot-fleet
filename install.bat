@echo off
rem MuseBot Fleet one-command install (Windows)
setlocal
cd /d %~dp0

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node 18+ first: https://nodejs.org/
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo Node %%v OK

cd mc-bot
if not exist node_modules (
  echo Installing dependencies...
  call npm install --omit=dev
) else (
  echo Dependencies already installed, skipping.
)

if not exist config.json (
  copy /y ..\config.example.json config.json >nul
  echo Created mc-bot\config.json - edit server host/port, bot count, AuthMe, owners.
) else (
  echo mc-bot\config.json exists, kept.
)

if not exist memory mkdir memory
if not exist memory\SHARED.md (
  copy /y ..\examples\SHARED.example.md memory\SHARED.md >nul
  echo Created mc-bot\memory\SHARED.md
)

for /f "delims=" %%c in ('node -e "try{console.log(require('./config.json').bots.count||10)}catch(e){console.log(10)}"') do set COUNT=%%c
for /f "delims=" %%p in ('node -e "try{console.log(require('./config.json').bots.namePrefix||'MuseBot')}catch(e){console.log('MuseBot')}"') do set PREFIX=%%p
for /l %%i in (1,1,%COUNT%) do call :mkbot %%i

if not exist ..\mc-bot-password.txt (
  echo NOTE: create mc-bot-password.txt next to mc-bot folder with the bot AuthMe password. Never commit it.
)

echo.
echo Done. Start the fleet with:
echo   mc-bot\start-fleet.bat
pause
exit /b 0

:mkbot
if "%1"=="1" (set NAME=%PREFIX%) else (set NAME=%PREFIX%%1)
if not exist "memory\%NAME%.md" (
  powershell -NoProfile -Command "(Get-Content ..\examples\bot-memory.example.md -Raw) -replace '<BotName>','%NAME%' | Set-Content -Encoding UTF8 'memory\%NAME%.md'"
  echo Created memory\%NAME%.md
)
exit /b 0
