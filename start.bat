@echo off
cd /d "%~dp0"
set PYTHONUTF8=1
echo Starting Vocab Review Book...
echo Open http://127.0.0.1:8000 in your browser.
python app.py
pause
