@echo off
rem Starts the WhatsApp voice2text local service. Launched hidden at login from the Startup folder.
setlocal
set "APP=%~dp0.."
set "LOGDIR=%LOCALAPPDATA%\whatsapp-voice2text"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
set HF_HUB_OFFLINE=1
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
cd /d "%APP%\server"
"%APP%\.venv\Scripts\python.exe" -u server.py >> "%LOGDIR%\server.log" 2>&1
