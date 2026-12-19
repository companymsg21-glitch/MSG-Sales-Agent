#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

PID_FILE="data/server.pid"
if [ ! -f "$PID_FILE" ]; then
  echo "Server is not running (no PID file)."
  exit 0
fi

PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
  echo "Stale PID file removed (process not running)."
  rm -f "$PID_FILE"
  exit 0
fi

echo "Stopping server (PID $PID)..."
kill -TERM "$PID" 2>/dev/null || true
for _ in $(seq 1 15); do
  if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "Server stopped cleanly."
    exit 0
  fi
  sleep 1
done

echo "Process did not stop within 15s; sending SIGKILL."
kill -KILL "$PID" 2>/dev/null || true
rm -f "$PID_FILE"
echo "Server stopped."
