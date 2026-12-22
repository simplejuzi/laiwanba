#!/usr/bin/env bash
set -u

cd "$(dirname "$0")" || exit 1

PID_FILE="server.pid"
LOG_FILE="server.log"
DEFAULT_HOST="http://127.0.0.1:${PORT:-3210}"

if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "服务已在运行，PID $(cat "$PID_FILE")"
  grep -m1 '房主页面' "$LOG_FILE" 2>/dev/null || echo "房主页面：$DEFAULT_HOST"
  exit 0
fi

if [ -f "$PID_FILE" ]; then
  rm -f "$PID_FILE"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node，请确认 DSH 的 Node 环境可用。"
  exit 1
fi

if [ ! -f server.js ]; then
  echo "缺少 server.js。"
  exit 1
fi

: > "$LOG_FILE"
nohup node server.js >> "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
sleep 1.5

if kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "已启动，PID $(cat "$PID_FILE")"
  cat "$LOG_FILE"
  echo
  echo "把上面的“房主页面”在房主手机浏览器打开。"
else
  echo "启动失败，日志如下："
  cat "$LOG_FILE"
  rm -f "$PID_FILE"
  exit 1
fi
