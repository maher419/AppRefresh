@echo off
title مدير تحديثات البرامج
color 0A

echo.
echo  ========================================
echo     📦 مدير تحديثات البرامج
echo  ========================================
echo.
echo  جاري تشغيل الخادم المحلي...
echo.

cd /d "%~dp0"
start http://localhost:3777
node server.js

pause