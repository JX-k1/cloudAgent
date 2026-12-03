@echo off
setlocal
set "ROOT=%~dp0"

if not exist "%ROOT%current.txt" goto portable
set /p VER=<"%ROOT%current.txt"
if not exist "%ROOT%versions\%VER%\gui.ps1" goto portable
start "JxAgent Connector" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%ROOT%versions\%VER%\gui.ps1"
exit /b 0

:portable
if not exist "%ROOT%gui.ps1" goto missing
start "JxAgent Connector" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%ROOT%gui.ps1"
exit /b 0

:missing
echo Cannot find gui.ps1. Please unzip the full package again.
pause
exit /b 1


