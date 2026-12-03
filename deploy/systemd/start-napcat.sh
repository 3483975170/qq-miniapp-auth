#!/usr/bin/env bash
# 原生进程版启动脚本：显式起 Xvfb，再前台跑 QQ。
# 不用 xvfb-run —— 它在部分内核上会卡在「等 X server ready」，QQ 一直不启动。
set -eu

DISPLAY_NUM="${DISPLAY_NUM:-99}"
SCREEN="${SCREEN:-1280x1024x24}"
QQ_DIR="${QQ_DIR:-/opt/QQ}"

rm -f "/tmp/.X${DISPLAY_NUM}-lock"
Xvfb ":${DISPLAY_NUM}" -screen 0 "$SCREEN" -nolisten tcp >/tmp/xvfb.log 2>&1 &
sleep 3

export DISPLAY=":${DISPLAY_NUM}"
export NAPCAT_WEBUI_PREFERRED_PORT="${NAPCAT_WEBUI_PREFERRED_PORT:-6099}"

cd "$QQ_DIR"
exec ./qq --no-sandbox
