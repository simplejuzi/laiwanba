#!/usr/bin/env bash
set -u

cd "$(dirname "$0")" || exit 1

if [ ! -f server.pid ]; then
  echo "没有找到 server.pid，服务可能本来就没运行。"
  exit 0
fi

pid="$(cat server.pid)"
if kill -0 "$pid" 2>/dev/null; then
  kill "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.4
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
  fi
  echo "已停止，PID $pid"
else
  echo "PID $pid 已经不在运行"
fi

rm -f server.pid
