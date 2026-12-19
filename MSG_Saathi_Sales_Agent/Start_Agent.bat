@echo off
cd /d "%~dp0"
if not exist .env copy .env.example .env
if not exist data\leads.csv copy data\leads.example.csv data\leads.csv
py -3 main.py doctor
py -3 main.py run
pause
