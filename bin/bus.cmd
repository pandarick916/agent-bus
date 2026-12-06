@echo off
rem agent-bus CLI shim (used by WorkBuddy skills when MCP is unavailable)
setlocal
if "%AGENT_BUS_HOME%"=="" set "AGENT_BUS_HOME=%~dp0.."
node "%AGENT_BUS_HOME%\bin\bus.mjs" %*

