@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Enable-HTML-Launcher.ps1" %*
if errorlevel 1 (
  echo Launcher setup failed. Keep all files from the ZIP in the same folder.
  pause
  exit /b 1
)
