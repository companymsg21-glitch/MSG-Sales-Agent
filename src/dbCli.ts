/**
 * Phase 09 — CLI utility for SQLite backup, restore, idempotent JSON import, and health stats.
 * Usage:
 *   node dist/src/dbCli.js backup [outputPath]
 *   node dist/src/dbCli.js restore <backupPath> [targetPath]
 *   node dist/src/dbCli.js import-json [jsonPath] [sqlitePath]
 *   node dist/src/dbCli.js stats [sqlitePath]
 */
import path from 'node:path';
import { DB } from './db.js';
import { DEFAULT_SQLITE_PATH, detectLegacyPythonSqlite, restoreSqliteBackup, SqliteStore } from './sqliteStore.js';

const cmd = process.argv[2] ?? 'stats';
const dbPath = process.env.STATE_FILE && /\.sqlite|\.db$/i.test(process.env.STATE_FILE)
  ? process.env.STATE_FILE
  : DEFAULT_SQLITE_PATH;

try {
  if (cmd === 'backup') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = process.argv[3] ?? path.join('backups', `msg_saathi-${stamp}.sqlite3`);
    const store = new SqliteStore(dbPath);
    try {
      const res = store.backupTo(outPath);
      console.log(JSON.stringify({ ok: true, ...res }));
    } finally {
      store.close();
    }
  } else if (cmd === 'restore') {
    const src = process.argv[3];
    if (!src) throw new Error('Usage: restore <backupPath> [targetPath]');
    const dst = process.argv[4] ?? dbPath;
    const res = restoreSqliteBackup(src, dst);
    console.log(JSON.stringify({ ok: true, ...res }));
  } else if (cmd === 'import-json') {
    const jsonPath = process.argv[3] ?? 'data/state.json';
    const target = process.argv[4] ?? dbPath;
    const store = new SqliteStore(target);
    try {
      const res = store.importJsonIdempotent(jsonPath, new DB());
      console.log(JSON.stringify({ ok: true, ...res }));
    } finally {
      store.close();
    }
  } else if (cmd === 'stats') {
    const store = new SqliteStore(dbPath);
    try {
      const health = store.healthCheck();
      const legacy = detectLegacyPythonSqlite();
      console.log(JSON.stringify({ dbPath, ...health, legacyPythonSqlite: legacy }));
    } finally {
      store.close();
    }
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
}
