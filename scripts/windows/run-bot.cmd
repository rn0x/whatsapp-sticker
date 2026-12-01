@echo off
setlocal
cd /d "%~dp0..\.."
set "PATH=%ProgramFiles%\nodejs;%PATH%"

if not exist "logs" mkdir "logs"

rem Keep one previous log once the active file passes ~10 MB.
if exist "logs\sticker-bot.log" (
  for %%A in ("logs\sticker-bot.log") do (
    if %%~zA GTR 10485760 (
      if exist "logs\sticker-bot.log.1" del /q "logs\sticker-bot.log.1"
      move /y "logs\sticker-bot.log" "logs\sticker-bot.log.1" >nul
    )
  )
)

node src\index.mjs >> "logs\sticker-bot.log" 2>&1
exit /b %ERRORLEVEL%
