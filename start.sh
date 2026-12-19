#!/usr/bin/env bash
set -euo pipefail

# Single-command launcher for MSG Saathi Sales Intelligence (MX Linux / Debian).
# Prevents duplicate instances via PID file and binds to localhost by default.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

PID_FILE="data/server.pid"
LOG_FILE="data/server.log"
mkdir -p data backups

if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Server is already running (PID $OLD_PID)."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if [ ! -f dist/server.js ]; then
  echo "Production build not found; running npm run build..."
  npm run build
fi

# Load .env safely if present (do not print values)
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-3000}"
export NODE_ENV="${NODE_ENV:-production}"
export STATE_FILE="${STATE_FILE:-data/msg_saathi.sqlite3}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=512}"

nohup node dist/server.js >>"$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"
sleep 1

if ! kill -0 "$NEW_PID" 2>/dev/null; then
  rm -f "$PID_FILE"
  echo "ERROR: Server failed to start. Check $LOG_FILE for details." >&2
  exit 1
fi

echo "MSG Saathi Sales Intelligence started (PID $NEW_PID) at http://${HOST}:${PORT}"
