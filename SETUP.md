# MSG Saathi Sales Intelligence — MX Linux Deployment Guide

Target hardware: Debian-based MX Linux, **4 GB RAM + 4 GB swap**, **Node.js 22+ LTS** (built-in `node:sqlite`, no native database addon needed).

## 1. Install & Build

```bash
chmod +x setup.sh start.sh stop.sh status.sh backup.sh
./setup.sh
```

`setup.sh` verifies Node.js 22+, creates private `data/` and `backups/` directories (`chmod 700`), copies `.env.example` to `.env` (`chmod 600`) if missing, installs minimal dependencies, and compiles TypeScript to `dist/`.

## 2. Configure

Edit `.env` on the server (never commit `.env`):

- Set `ADMIN_PASSWORD` (minimum 8 characters) to lock all administrative APIs.
- Keep `LIVE_SEND=false`, `AUTO_SEND=false`, `CAMPAIGN_APPROVED=false`, and `WHATSAPP_ENABLED=false` until every check in **Overview → Production readiness** reports `READY`.
- Set `GEMINI_API_KEY`, SMTP sender profile credentials (max 7), `GLOBAL_REPLY_TO` / `GMAIL_REPLY_TO_INBOX`, and optional Meta WhatsApp Cloud API secrets (max 7) only on the server.
- Default caps/intervals: `DAILY_SEND_CAP=30`, `SEND_INTERVAL_SECONDS=300`, `DISCOVERY_INTERVAL_SECONDS=900`, `LLM_RESEARCH_LIMIT=5`, `LLM_DRAFT_LIMIT=15`.

## 3. Run & Manage

```bash
./start.sh    # Starts dashboard + API on http://127.0.0.1:3000 (prevents duplicate instances)
./status.sh   # Shows PID, memory usage, health endpoint, and SQLite DB size
./stop.sh     # Graceful SIGTERM stop
```

## 4. Database Backup & Restore

```bash
./backup.sh                                           # Creates verified online backup in backups/
node dist/src/dbCli.js stats                          # Checks SQLite integrity and row counts
node dist/src/dbCli.js restore backups/<file>.sqlite3 # Integrity-checks backup, keeps pre-restore copy
node dist/src/dbCli.js import-json data/state.json    # Validated idempotent import (never deletes data)
```

## 5. Legacy Python SQLite Recovery Note

If migrating from an older Python/SQLite checkout, copy that `.db`/`.sqlite3` file safely into `data/` before running any manual import. If no legacy file is present, the app reports it honestly without fabricating recovery.
