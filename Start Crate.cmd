@echo off
title Crate
cd /d "%~dp0"
for %%F in (crate.html server.js songs.js) do if not exist "%%F" (
  echo %%F is missing. Keep all four Crate files in the same folder.
  echo If you opened this from a zip, extract the zip first.
  pause
  exit /b 1
)
where node >nul 2>nul
if errorlevel 1 (
  echo Crate needs Node.js to run. Install it from https://nodejs.org
  echo then double-click Start Crate again.
  pause
  exit /b 1
)
node server.js
if errorlevel 1 pause
