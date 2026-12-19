@echo off
cd /d "%~dp0"
if not exist .env copy .env.example .env
if not exist data\leads.csv copy data\leads.example.csv data\leads.csv
py -3 main.py run --once
py -3 main.py dashboard --open
pause
