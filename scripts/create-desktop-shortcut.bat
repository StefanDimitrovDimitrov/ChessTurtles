@echo off
REM Double-click once to put the "Chess Review" start/stop icon on your desktop
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-desktop-shortcut.ps1"
pause
