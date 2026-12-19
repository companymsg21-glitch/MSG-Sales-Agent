#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
bash setup_linux.sh
python3 main.py run --once
python3 main.py dashboard
