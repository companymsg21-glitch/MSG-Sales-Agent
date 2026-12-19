#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
bash setup_linux.sh
if [[ "${1:-}" == "--live" ]]; then
  exec python3 main.py run --live
elif [[ "$#" == 0 ]]; then
  exec python3 main.py run
else
  echo "Usage: bash start_agent.sh [--live]" >&2
  exit 2
fi
