@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
dotnet run --project src/Backend --launch-profile WhatDidYouJustSay -- --Quiz:OpenBrowser=true
if errorlevel 1 goto failed
exit /b
:failed
pause
exit /b 1
