@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ConvBoard\Enable-HTML-Launcher.ps1" %*
if errorlevel 1 (
  echo Launcher setup failed. Close running keyboard apps and check the Windows app ZIP.
  pause
  exit /b 1
)
