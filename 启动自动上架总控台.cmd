@echo off
chcp 65001 >nul
title 亚马逊美国站多店裂变自动上架总控台 v1.0
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [错误] 未检测到 Node.js 运行环境，请先安装 Node.js v22.5 或更高版本（64位）。
  pause
  exit /b 1
)

echo ==============================================================
echo   亚马逊美国站（内衣类目）多店裂变自动上架总控台
echo   本地地址: http://127.0.0.1:62280/
echo   请勿关闭本黑色窗口，上架期间保持后台运行即可。
echo ==============================================================

start "" "http://127.0.0.1:62280/"
node server\index.cjs
pause
