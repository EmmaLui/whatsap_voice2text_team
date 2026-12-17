@echo off
rem WhatsApp voice2text - remove the local service on Windows
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\uninstall.ps1"
pause
