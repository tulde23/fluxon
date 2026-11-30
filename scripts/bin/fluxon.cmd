@echo off
rem fluxon: the CLI, MCP server and window of an installed Fluxon (2026-11-30).
rem Runs the CLI bundled in the app on the app's own runtime, as Node, so nothing else is
rem needed: no Node install, no checkout. The installer puts this folder on the user PATH.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\Fluxon.exe" "%~dp0..\app.asar\out\main\cli.js" %*
exit /b %ERRORLEVEL%
