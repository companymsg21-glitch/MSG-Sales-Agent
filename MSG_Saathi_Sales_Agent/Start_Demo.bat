@echo off
cd /d "%~dp0"
py -3 main.py demo
if errorlevel 1 pause
if exist data\demo_report.html start "" data\demo_report.html
pause
