@echo off
rem Starts the WhatsApp translate (team edition) local service. Launched hidden at login from the Startup folder.
setlocal
set "APP=%~dp0.."
set "LOGDIR=%LOCALAPPDATA%\wa-translate-team"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
set HF_HUB_OFFLINE=1
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
cd /d "%APP%\server"
"%APP%\.venv\Scripts\python.exe" -u server.py --voice --no-browser >> "%LOGDIR%\server.log" 2>&1
