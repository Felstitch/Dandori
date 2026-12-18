@echo off
rem Opens Dandori as a desktop app (run "npm install" once first).
cd /d "%~dp0"
start "" "node_modules\electron\dist\electron.exe" .
