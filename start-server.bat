@echo off
REM Start the Chess Review server (double-click this file)
title Chess Review server
cd /d "%~dp0"

REM Change the port here if you use another one
uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000

REM Keep the window open if the server stops or fails, so you can read the error
pause
