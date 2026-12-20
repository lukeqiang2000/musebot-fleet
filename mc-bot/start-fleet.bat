@echo off
chcp 65001 >nul
title MuseBot 舰队启动器
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-fleet-menu.ps1"
pause
