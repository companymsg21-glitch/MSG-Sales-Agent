#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

mkdir -p backups
chmod 700 backups

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${1:-backups/msg_saathi-${STAMP}.sqlite3}"

if [ ! -f dist/src/dbCli.js ]; then
  echo "Production build missing; running npm run build..."
  npm run build
fi

node dist/src/dbCli.js backup "$OUT"
echo "Backup verified and written to $OUT"
