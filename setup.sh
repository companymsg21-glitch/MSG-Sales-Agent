#!/usr/bin/env bash
set -euo pipefail

# MSG Saathi Sales Intelligence — MX Linux / Debian Setup
# Targets Node.js 22+ LTS with 4GB RAM + 4GB swap.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required (Node.js 22+ LTS recommended for built-in node:sqlite)." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "ERROR: Node.js 22+ LTS required (found v$(node -v))." >&2
  exit 1
fi

echo "Node.js v$(node -p "process.versions.node") detected."
mkdir -p data backups
chmod 700 data backups

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  chmod 600 .env
  echo "Created .env from .env.example (permissions 600). Edit server secrets before enabling integrations."
fi

echo "Installing minimal dependencies..."
if [ -f package-lock.json ]; then
  npm ci
else
  npm install
fi

echo "Building TypeScript production bundle..."
npm run build

echo "Setup complete. Run ./start.sh to launch the server and dashboard on http://127.0.0.1:3000"
