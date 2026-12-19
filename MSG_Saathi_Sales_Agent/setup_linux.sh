#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
if ! command -v python3 >/dev/null; then
  echo "Python 3 is missing. Install your distribution's python3 package first." >&2
  exit 1
fi
python3 -c 'import sys; sys.exit("Python 3.9+ is required") if sys.version_info < (3,9) else print("Python",sys.version.split()[0],"OK")'
if [[ ! -f .env ]]; then
  umask 077
  cp .env.example .env
  chmod 600 .env
  echo "Created .env (private permissions). Configure it with your own values."
fi
if [[ ! -f data/leads.csv ]]; then
  cp data/leads.example.csv data/leads.csv
  echo "Created data/leads.csv; add authorized lead records."
fi
python3 main.py doctor
