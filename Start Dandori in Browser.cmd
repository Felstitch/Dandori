@echo off
rem Starts Dandori and opens it in your browser.
cd /d "%~dp0"
start "" http://localhost:4317
node server.js
