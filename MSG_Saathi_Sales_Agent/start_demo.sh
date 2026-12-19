#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
python3 main.py demo
if command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  xdg-open "$PWD/data/demo_report.html" >/dev/null 2>&1 || true
else
  printf 'Open in your browser: %s\n' "$PWD/data/demo_report.html"
fi
