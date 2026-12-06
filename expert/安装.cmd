@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Installing agent-bus expert...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
echo.
pause
