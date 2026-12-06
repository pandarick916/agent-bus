@echo off
chcp 65001 >nul
set "WB=%USERPROFILE%\.workbuddy"
set "RT=%USERPROFILE%\.agent-bus"
if exist "%WB%\plugins\cache\my-experts\agent-bus-operator" rd /s /q "%WB%\plugins\cache\my-experts\agent-bus-operator"
if exist "%WB%\skills\agent-bus" rd /s /q "%WB%\skills\agent-bus"
if exist "%WB%\skills\agent-bus-handoff" rd /s /q "%WB%\skills\agent-bus-handoff"
if exist "%WB%\skills\agent-bus-verify" rd /s /q "%WB%\skills\agent-bus-verify"
if exist "%RT%" rd /s /q "%RT%"
echo Done. Your project traces (.agent-bus folders) are kept.
pause
