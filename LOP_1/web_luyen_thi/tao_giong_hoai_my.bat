@echo off
cd /d "%~dp0"
echo Dang tao bo sung cac file giong Hoai My con thieu...
uv run --with edge-tts python tao_giong_hoai_my.py
pause
