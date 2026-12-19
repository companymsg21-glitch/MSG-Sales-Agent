#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

PID_FILE="data/server.pid"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-3000}"
DB_FILE="${STATE_FILE:-data/msg_saathi.sqlite3}"

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "Status: RUNNING (PID $PID)"
    ps -o pid,rss,vsz,etime,comm -p "$PID" || true
  else
    echo "Status: STOPPED (stale PID file)"
  fi
else
  echo "Status: STOPPED"
fi

if command -v curl >/dev/null 2>&1; then
  HEALTH="$(curl -s -m 3 "http://${HOST}:${PORT}/api/health" 2>/dev/null || echo 'unreachable')"
  echo "Health (http://${HOST}:${PORT}/api/health): $HEALTH"
fi

if [ -f "$DB_FILE" ]; then
  SIZE="$(wc -c < "$DB_FILE" | tr -d ' ')"
  echo "Database: $DB_FILE (${SIZE} bytes)"
else
  echo "Database: not initialized yet ($DB_FILE)"
fi
