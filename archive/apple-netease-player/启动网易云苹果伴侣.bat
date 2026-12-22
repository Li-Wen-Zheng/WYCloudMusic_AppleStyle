@echo off
chcp 65001 >nul
title 网易云 · 苹果风格沉浸伴侣

cd /d "%~dp0"

:: 如果网易云音乐没启动，自动拉起官方客户端
tasklist /FI "IMAGENAME eq cloudmusic.exe" 2>NUL | find /I "cloudmusic.exe" >NUL
if "%ERRORLEVEL%"=="1" (
  if exist "D:\wangYiCloudMusic\cloudmusic.exe" (
    start "" "D:\wangYiCloudMusic\cloudmusic.exe"
  )
)

:: 直接以原生无边框桌面窗口启动（无浏览器边框、无地址栏、无黑框）
where pythonw >NUL 2>&1
if "%ERRORLEVEL%"=="0" (
  start "" pythonw "%~dp0desktop_app.py"
  exit /b 0
)

start "" python "%~dp0desktop_app.py"
