/**
 * Phase 09 — Durable SQLite persistence using built-in node:sqlite (Node.js 22+ LTS).
 * - Zero native npm dependencies (optimal for 4GB RAM Debian / MX Linux).
 * - WAL durability, atomic message reservations, transactional quota accounting.
 * - Validated, idempotent JSON state import (never deletes or overwrites existing data).
 * - Safe online SQLite backup (VACUUM INTO) and integrity-checked restore.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type AiCacheEntry,
  type DB,
  emptyTaskMetrics,
  type EventRecord,
  type Lead,
  type Message,
  type MessageHistoryEntry,
  nowIso,
  type ReplyRecord,
} from './db.js';

export const DEFAULT_SQLITE_PATH = 'data/msg_saathi.sqlite3';
const SCHEMA_VERSION = 1;

export function isSqlitePath(filePath: string): boolean {
  return /\.(sqlite|sqlite3|db)$/i.test(filePath);
}

function openSqlite(filePath: string): DatabaseSync {
  if (filePath !== ':memory:') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const conn = new DatabaseSync(filePath);
  conn.exec('PRAGMA journal_mode = WAL;');
  conn.exec('PRAGMA synchronous = FULL;');
  conn.exec('PRAGMA busy_timeout = 5000;');
  conn.exec('PRAGMA foreign_keys = ON;');
  ensureSchema(conn);
  return conn;
}

export function ensureSchema(conn: DatabaseSync): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY,
      fingerprint TEXT UNIQUE NOT NULL,
      company TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      signal TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      demo INTEGER NOT NULL DEFAULT 0,
      score INTEGER NOT NULL DEFAULT 0,
      stage TEXT NOT NULL DEFAULT 'discovered',
      reason TEXT NOT NULL DEFAULT '',
      consent_email TEXT NOT NULL DEFAULT '',
      consent_wa TEXT NOT NULL DEFAULT '',
      suppression INTEGER NOT NULL DEFAULT 0,
      budget INTEGER NOT NULL DEFAULT 0,
      authority INTEGER NOT NULL DEFAULT 0,
      need INTEGER NOT NULL DEFAULT 0,
      timeline INTEGER NOT NULL DEFAULT 0,
      email_source_url TEXT NOT NULL DEFAULT '',
      email_evidence TEXT NOT NULL DEFAULT '',
      score_breakdown_json TEXT NOT NULL DEFAULT '',
      recommended_service TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      lead_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      approved INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL DEFAULT 'template',
      sender_profile TEXT NOT NULL DEFAULT 'primary',
      created_at TEXT NOT NULL,
      sent_at TEXT,
      remote_id TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      source_provider TEXT NOT NULL DEFAULT '',
      wa_delivery_status TEXT,
      wa_status_at TEXT,
      reserved_by TEXT,
      reserved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS message_history (
      idx INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL,
      lead_id INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      body TEXT NOT NULL,
      mode TEXT NOT NULL,
      source_provider TEXT NOT NULL,
      replaced_at TEXT NOT NULL,
      reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS routes (
      route_key TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS replies (
      id INTEGER PRIMARY KEY,
      lead_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      external_id TEXT UNIQUE NOT NULL,
      body TEXT NOT NULL,
      intent TEXT NOT NULL,
      needs_operator INTEGER NOT NULL DEFAULT 0,
      escalation_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      lead_id INTEGER,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL,
      ts TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_cache (
      cache_key TEXT PRIMARY KEY,
      task TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      content TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quotas (
      scope TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scope, day)
    );
  `);
  const ts = nowIso();
  conn
    .prepare('INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)')
    .run('schema_version', String(SCHEMA_VERSION), ts);
}

function setMeta(conn: DatabaseSync, key: string, value: unknown): void {
  conn
    .prepare(
      'INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
    )
    .run(key, JSON.stringify(value), nowIso());
}

function getMeta<T>(conn: DatabaseSync, key: string, fallback: T): T {
  const row = conn.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export class SqliteStore {
  readonly filePath: string;
  private conn: DatabaseSync;

  constructor(filePath: string = DEFAULT_SQLITE_PATH) {
    this.filePath = filePath;
    this.conn = openSqlite(filePath);
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      // Ignore already-closed handle.
    }
  }

  /** Atomically reserve a message for delivery (prevents duplicate sends across crashes or concurrent workers). */
  reserveMessage(messageId: number, workerId: string): boolean {
    this.conn.exec('BEGIN IMMEDIATE');
    try {
      const row = this.conn
        .prepare('SELECT status, approved, reserved_by FROM messages WHERE id = ?')
        .get(messageId) as { status: string; approved: number; reserved_by: string | null } | undefined;
      if (!row || row.status !== 'approved' || row.approved !== 1 || row.reserved_by) {
        this.conn.exec('ROLLBACK');
        return false;
      }
      const ts = nowIso();
      const res = this.conn
        .prepare(
          "UPDATE messages SET status='sending', reserved_by=?, reserved_at=?, sent_at=COALESCE(sent_at, ?) WHERE id=? AND status='approved' AND reserved_by IS NULL",
        )
        .run(workerId, ts, ts, messageId);
      this.conn.exec('COMMIT');
      return Number(res.changes ?? 0) === 1;
    } catch (err) {
      this.conn.exec('ROLLBACK');
      throw err;
    }
  }

  /** Atomically increment a daily quota counter only if below maxCap. */
  tryConsumeQuota(scope: string, day: string, maxCap: number): { ok: boolean; count: number } {
    this.conn.exec('BEGIN IMMEDIATE');
    try {
      const row = this.conn
        .prepare('SELECT count FROM quotas WHERE scope = ? AND day = ?')
        .get(scope, day) as { count: number } | undefined;
      const current = Number(row?.count ?? 0);
      if (current >= maxCap) {
        this.conn.exec('ROLLBACK');
        return { ok: false, count: current };
      }
      const next = current + 1;
      this.conn
        .prepare(
          'INSERT INTO quotas (scope, day, count) VALUES (?, ?, ?) ON CONFLICT(scope, day) DO UPDATE SET count = ?',
        )
        .run(scope, day, next, next);
      this.conn.exec('COMMIT');
      return { ok: true, count: next };
    } catch (err) {
      this.conn.exec('ROLLBACK');
      throw err;
    }
  }

  getQuota(scope: string, day: string): number {
    const row = this.conn
      .prepare('SELECT count FROM quotas WHERE scope = ? AND day = ?')
      .get(scope, day) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  /** Mark interrupted `sending` messages as `uncertain` on startup so they are never auto-retried. */
  recoverInterruptedSends(): number {
    const res = this.conn
      .prepare(
        "UPDATE messages SET status='uncertain', error='INTERRUPTED: server restarted mid-send; verify manually' WHERE status='sending'",
      )
      .run();
    return Number(res.changes ?? 0);
  }

  saveFromDb(db: DB): void {
    this.conn.exec('BEGIN IMMEDIATE');
    try {
      setMeta(this.conn, 'sequences', db.getSequences());
      setMeta(this.conn, 'last_sent_at', Object.fromEntries(db.lastSentAt));
      setMeta(this.conn, 'paused_queues', Object.fromEntries(db.pausedQueues));
      setMeta(this.conn, 'suppression', Object.fromEntries(db.suppression));
      setMeta(this.conn, 'worker_snapshot', db.workerSnapshot);
      setMeta(this.conn, 'llm_metrics', db.llmMetrics);
      setMeta(this.conn, 'admin_auth', db.adminAuth);
      setMeta(this.conn, 'settings_overrides', db.settingsOverrides);
      setMeta(this.conn, 'wa_processed_events', db.waProcessedEvents.slice(-2000));
      setMeta(this.conn, 'wa_inbound_at', Object.fromEntries(db.waInboundAt));
      setMeta(this.conn, 'wa_profile_status', Object.fromEntries(db.waProfileStatus));

      const upsertLead = this.conn.prepare(`
        INSERT INTO leads (
          id, fingerprint, company, city, category, website, source_url, signal, evidence,
          email, phone, demo, score, stage, reason, consent_email, consent_wa, suppression,
          budget, authority, need, timeline, email_source_url, email_evidence,
          score_breakdown_json, recommended_service, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          company=excluded.company, city=excluded.city, category=excluded.category,
          website=excluded.website, source_url=excluded.source_url, signal=excluded.signal,
          evidence=excluded.evidence, email=excluded.email, phone=excluded.phone,
          demo=excluded.demo, score=excluded.score, stage=excluded.stage, reason=excluded.reason,
          consent_email=excluded.consent_email, consent_wa=excluded.consent_wa,
          suppression=excluded.suppression, budget=excluded.budget, authority=excluded.authority,
          need=excluded.need, timeline=excluded.timeline, email_source_url=excluded.email_source_url,
          email_evidence=excluded.email_evidence, score_breakdown_json=excluded.score_breakdown_json,
          recommended_service=excluded.recommended_service, updated_at=excluded.updated_at
      `);
      for (const l of db.leads) {
        upsertLead.run(
          l.id, l.fingerprint, l.company, l.city, l.category, l.website, l.source_url, l.signal, l.evidence,
          l.email, l.phone, l.demo, l.score, l.stage, l.reason, l.consent_email, l.consent_wa, l.suppression,
          l.budget, l.authority, l.need, l.timeline, l.email_source_url ?? '', l.email_evidence ?? '',
          l.score_breakdown ? JSON.stringify(l.score_breakdown) : '',
          l.recommended_service ?? '', l.created_at, l.updated_at,
        );
      }

      const upsertMsg = this.conn.prepare(`
        INSERT INTO messages (
          id, lead_id, channel, kind, subject, body, status, approved, mode, sender_profile,
          created_at, sent_at, remote_id, error, revision, source_provider, wa_delivery_status, wa_status_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          channel=excluded.channel, subject=excluded.subject, body=excluded.body, status=excluded.status,
          approved=excluded.approved, mode=excluded.mode, sender_profile=excluded.sender_profile,
          sent_at=excluded.sent_at, remote_id=excluded.remote_id, error=excluded.error,
          revision=excluded.revision, source_provider=excluded.source_provider,
          wa_delivery_status=excluded.wa_delivery_status, wa_status_at=excluded.wa_status_at
      `);
      for (const m of db.messages) {
        upsertMsg.run(
          m.id, m.lead_id, m.channel, m.kind, m.subject, m.body, m.status, m.approved, m.mode,
          m.sender_profile, m.created_at, m.sent_at, m.remote_id, m.error, m.revision ?? 1,
          m.source_provider ?? '', m.wa_delivery_status ?? null, m.wa_status_at ?? null,
        );
      }

      // Sync message history idempotently by clearing & rewriting only when count grew.
      const histCount = (this.conn.prepare('SELECT COUNT(*) as c FROM message_history').get() as { c: number }).c;
      if (db.messageHistory.length > histCount) {
        const insHist = this.conn.prepare(`
          INSERT INTO message_history (message_id, lead_id, revision, body, mode, source_provider, replaced_at, reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const h of db.messageHistory.slice(histCount)) {
          insHist.run(h.message_id, h.lead_id, h.revision, h.body, h.mode, h.source_provider, h.replaced_at, h.reason);
        }
      }

      const upsertRoute = this.conn.prepare(
        'INSERT INTO routes (route_key, profile_id) VALUES (?, ?) ON CONFLICT(route_key) DO UPDATE SET profile_id=excluded.profile_id',
      );
      for (const [k, v] of db.routes) {
        upsertRoute.run(k, v);
      }

      const insReply = this.conn.prepare(`
        INSERT OR IGNORE INTO replies (id, lead_id, channel, external_id, body, intent, needs_operator, escalation_reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of db.replies) {
        insReply.run(
          r.id, r.lead_id, r.channel, r.external_id, r.body, r.intent,
          r.needs_operator ? 1 : 0, r.escalation_reason ?? '', r.created_at,
        );
      }

      const insEvent = this.conn.prepare(
        'INSERT OR IGNORE INTO events (id, lead_id, kind, detail, ts) VALUES (?, ?, ?, ?, ?)',
      );
      for (const e of db.events.slice(-500)) {
        insEvent.run(e.id, e.lead_id, e.kind, e.detail, e.ts);
      }

      const upsertCache = this.conn.prepare(`
        INSERT INTO ai_cache (cache_key, task, provider, model, content, subject, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET content=excluded.content, subject=excluded.subject, created_at=excluded.created_at
      `);
      for (const [k, v] of Array.from(db.aiCache.entries()).slice(-500)) {
        upsertCache.run(k, v.task, v.provider, v.model, v.content, v.subject ?? '', v.created_at);
      }

      const upsertQuota = this.conn.prepare(
        'INSERT INTO quotas (scope, day, count) VALUES (?, ?, ?) ON CONFLICT(scope, day) DO UPDATE SET count=excluded.count',
      );
      for (const [day, count] of db.quotaCounts.global) upsertQuota.run('global', day, count);
      for (const [k, count] of db.quotaCounts.provider) {
        const [day, ...rest] = k.split(':');
        upsertQuota.run(`provider:${rest.join(':')}`, day, count);
      }
      for (const [k, count] of db.quotaCounts.sender) {
        const [day, ...rest] = k.split(':');
        upsertQuota.run(`sender:${rest.join(':')}`, day, count);
      }
      for (const [k, count] of db.waQuota.number) {
        const [day, ...rest] = k.split(':');
        upsertQuota.run(`wa:number:${rest.join(':')}`, day, count);
      }
      for (const [k, count] of db.waQuota.waba) {
        const [day, ...rest] = k.split(':');
        upsertQuota.run(`wa:waba:${rest.join(':')}`, day, count);
      }

      this.conn.exec('COMMIT');
    } catch (err) {
      this.conn.exec('ROLLBACK');
      throw err;
    }
  }

  loadIntoDb(db: DB): void {
    const seqs = getMeta<Record<string, number>>(this.conn, 'sequences', {});
    db.applySequences(seqs);

    const leads = this.conn.prepare('SELECT * FROM leads ORDER BY id ASC').all() as Array<Record<string, unknown>>;
    db.leads = leads.map((r) => {
      let bd: Lead['score_breakdown'];
      if (typeof r.score_breakdown_json === 'string' && r.score_breakdown_json) {
        try {
          bd = JSON.parse(r.score_breakdown_json) as Lead['score_breakdown'];
        } catch {
          bd = undefined;
        }
      }
      return {
        id: Number(r.id),
        fingerprint: String(r.fingerprint),
        company: String(r.company),
        city: String(r.city),
        category: String(r.category),
        website: String(r.website),
        source_url: String(r.source_url),
        signal: String(r.signal),
        evidence: String(r.evidence),
        email: String(r.email),
        phone: String(r.phone),
        demo: Number(r.demo),
        score: Number(r.score),
        stage: String(r.stage),
        reason: String(r.reason),
        consent_email: String(r.consent_email),
        consent_wa: String(r.consent_wa),
        suppression: Number(r.suppression),
        budget: Number(r.budget),
        authority: Number(r.authority),
        need: Number(r.need),
        timeline: Number(r.timeline),
        email_source_url: String(r.email_source_url ?? ''),
        email_evidence: String(r.email_evidence ?? ''),
        score_breakdown: bd,
        recommended_service: String(r.recommended_service ?? '') || undefined,
        created_at: String(r.created_at),
        updated_at: String(r.updated_at),
      };
    });

    const msgs = this.conn.prepare('SELECT * FROM messages ORDER BY id ASC').all() as Array<Record<string, unknown>>;
    db.messages = msgs.map((r) => ({
      id: Number(r.id),
      lead_id: Number(r.lead_id),
      channel: String(r.channel) as Message['channel'],
      kind: String(r.kind) as Message['kind'],
      subject: String(r.subject),
      body: String(r.body),
      status: String(r.status) as Message['status'],
      approved: Number(r.approved),
      mode: String(r.mode) as Message['mode'],
      sender_profile: String(r.sender_profile),
      created_at: String(r.created_at),
      sent_at: r.sent_at ? String(r.sent_at) : null,
      remote_id: String(r.remote_id),
      error: String(r.error),
      revision: Number(r.revision ?? 1),
      source_provider: String(r.source_provider ?? '') || undefined,
      wa_delivery_status: r.wa_delivery_status ? (String(r.wa_delivery_status) as Message['wa_delivery_status']) : undefined,
      wa_status_at: r.wa_status_at ? String(r.wa_status_at) : undefined,
    }));

    const hist = this.conn.prepare('SELECT * FROM message_history ORDER BY idx ASC').all() as Array<Record<string, unknown>>;
    db.messageHistory = hist.map((r) => ({
      message_id: Number(r.message_id),
      lead_id: Number(r.lead_id),
      revision: Number(r.revision),
      body: String(r.body),
      mode: String(r.mode) as MessageHistoryEntry['mode'],
      source_provider: String(r.source_provider),
      replaced_at: String(r.replaced_at),
      reason: String(r.reason),
    }));

    const routes = this.conn.prepare('SELECT route_key, profile_id FROM routes').all() as Array<{
      route_key: string;
      profile_id: string;
    }>;
    db.routes = new Map(routes.map((r) => [r.route_key, r.profile_id]));

    const replies = this.conn.prepare('SELECT * FROM replies ORDER BY id ASC').all() as Array<Record<string, unknown>>;
    db.replies = replies.map((r) => ({
      id: Number(r.id),
      lead_id: Number(r.lead_id),
      channel: String(r.channel) as ReplyRecord['channel'],
      external_id: String(r.external_id),
      body: String(r.body),
      intent: String(r.intent),
      needs_operator: Boolean(r.needs_operator),
      escalation_reason: String(r.escalation_reason ?? ''),
      created_at: String(r.created_at),
    }));

    const events = this.conn.prepare('SELECT * FROM events ORDER BY id ASC').all() as Array<Record<string, unknown>>;
    db.events = events.map((r) => ({
      id: Number(r.id),
      lead_id: r.lead_id === null ? null : Number(r.lead_id),
      kind: String(r.kind),
      detail: String(r.detail),
      ts: String(r.ts),
    }));

    const cache = this.conn.prepare('SELECT * FROM ai_cache').all() as Array<Record<string, unknown>>;
    db.aiCache = new Map(
      cache.map((r) => [
        String(r.cache_key),
        {
          key: String(r.cache_key),
          task: String(r.task) as AiCacheEntry['task'],
          provider: String(r.provider),
          model: String(r.model),
          content: String(r.content),
          subject: String(r.subject ?? '') || undefined,
          created_at: String(r.created_at),
        },
      ]),
    );

    db.quotaCounts.global = new Map();
    db.quotaCounts.provider = new Map();
    db.quotaCounts.sender = new Map();
    db.waQuota.number = new Map();
    db.waQuota.waba = new Map();
    const quotas = this.conn.prepare('SELECT scope, day, count FROM quotas').all() as Array<{
      scope: string;
      day: string;
      count: number;
    }>;
    for (const q of quotas) {
      if (q.scope === 'global') db.quotaCounts.global.set(q.day, Number(q.count));
      else if (q.scope.startsWith('provider:')) db.quotaCounts.provider.set(`${q.day}:${q.scope.slice(9)}`, Number(q.count));
      else if (q.scope.startsWith('sender:')) db.quotaCounts.sender.set(`${q.day}:${q.scope.slice(7)}`, Number(q.count));
      else if (q.scope.startsWith('wa:number:')) db.waQuota.number.set(`${q.day}:${q.scope.slice(10)}`, Number(q.count));
      else if (q.scope.startsWith('wa:waba:')) db.waQuota.waba.set(`${q.day}:${q.scope.slice(8)}`, Number(q.count));
    }

    db.lastSentAt = new Map(Object.entries(getMeta<Record<string, number>>(this.conn, 'last_sent_at', {})));
    db.pausedQueues = new Map(
      Object.entries(getMeta<Record<string, { reason: string; paused_at: string }>>(this.conn, 'paused_queues', {})),
    );
    db.suppression = new Map(
      Object.entries(getMeta<Record<string, { reason: string; ts: string }>>(this.conn, 'suppression', {})),
    );
    db.workerSnapshot = getMeta<Record<string, unknown> | null>(this.conn, 'worker_snapshot', null);
    const llm = getMeta<{ research?: Record<string, number>; draft?: Record<string, number> }>(
      this.conn,
      'llm_metrics',
      {},
    );
    db.llmMetrics = {
      research: { ...emptyTaskMetrics(), ...llm.research },
      draft: { ...emptyTaskMetrics(), ...llm.draft },
    };
    db.adminAuth = getMeta<DB['adminAuth']>(this.conn, 'admin_auth', null);
    db.settingsOverrides = getMeta<DB['settingsOverrides']>(this.conn, 'settings_overrides', {});
    db.waProcessedEvents = getMeta<string[]>(this.conn, 'wa_processed_events', []).slice(-2000);
    db.waInboundAt = new Map(
      Object.entries(getMeta<Record<string, number>>(this.conn, 'wa_inbound_at', {})).map(([k, v]) => [
        Number(k),
        Number(v),
      ]),
    );
    db.waProfileStatus = new Map(Object.entries(getMeta<Record<string, never>>(this.conn, 'wa_profile_status', {})));
  }

  /** Idempotent import of legacy data/state.json without overwriting or deleting existing records. */
  importJsonIdempotent(jsonPath: string, db: DB): { imported: boolean; reason: string; hash?: string } {
    if (!fs.existsSync(jsonPath)) {
      return { imported: false, reason: 'JSON state file not found' };
    }
    const raw = fs.readFileSync(jsonPath, 'utf-8');
    if (!raw.trim()) return { imported: false, reason: 'JSON state file empty' };
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const prevHash = getMeta<string>(this.conn, 'imported_json_hash', '');
    if (prevHash === hash) {
      return { imported: false, reason: 'Already imported (matching SHA-256)', hash };
    }
    // Validate JSON structure before importing.
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON state format');
    }
    // Only import into an empty DB so we never overwrite newer SQLite rows.
    const existingLeads = (this.conn.prepare('SELECT COUNT(*) as c FROM leads').get() as { c: number }).c;
    const existingMsgs = (this.conn.prepare('SELECT COUNT(*) as c FROM messages').get() as { c: number }).c;
    if (existingLeads > 0 || existingMsgs > 0) {
      setMeta(this.conn, 'imported_json_hash', hash);
      return { imported: false, reason: 'SQLite already contains records; preserved existing data', hash };
    }
    db.loadJsonState(jsonPath);
    this.saveFromDb(db);
    setMeta(this.conn, 'imported_json_hash', hash);
    return { imported: true, reason: `Imported ${db.leads.length} lead(s) and ${db.messages.length} message(s)`, hash };
  }

  /** Quick integrity check and row counts for diagnostics. */
  healthCheck(): { ok: boolean; integrity: string; leads: number; messages: number; replies: number; quotas: number } {
    const integrityRow = this.conn.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const count = (t: string) => (this.conn.prepare(`SELECT COUNT(*) as c FROM ${t}`).get() as { c: number }).c;
    return {
      ok: integrityRow.integrity_check === 'ok',
      integrity: integrityRow.integrity_check,
      leads: count('leads'),
      messages: count('messages'),
      replies: count('replies'),
      quotas: count('quotas'),
    };
  }

  /** Safe online backup via VACUUM INTO (works while WAL is active; never modifies source). */
  backupTo(backupPath: string): { path: string; bytes: number } {
    const resolved = path.resolve(backupPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    if (fs.existsSync(resolved)) {
      throw new Error(`Backup target already exists: ${resolved}`);
    }
    const escaped = resolved.replace(/'/g, "''");
    this.conn.exec(`VACUUM INTO '${escaped}';`);
    const stat = fs.statSync(resolved);
    return { path: resolved, bytes: stat.size };
  }
}

/** Validate backup integrity and atomically restore into targetPath (keeping a timestamped safety copy). */
export function restoreSqliteBackup(backupPath: string, targetPath: string): { restored: string; safetyCopy?: string } {
  const src = path.resolve(backupPath);
  const dst = path.resolve(targetPath);
  if (!fs.existsSync(src)) throw new Error(`Backup file not found: ${src}`);

  // Verify backup integrity before touching live DB.
  const probe = new DatabaseSync(src, { readOnly: true });
  try {
    const row = probe.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (row.integrity_check !== 'ok') {
      throw new Error(`Backup failed integrity check: ${row.integrity_check}`);
    }
  } finally {
    probe.close();
  }

  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let safetyCopy: string | undefined;
  if (fs.existsSync(dst)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    safetyCopy = `${dst}.pre-restore-${stamp}.bak`;
    fs.copyFileSync(dst, safetyCopy);
  }
  const tmp = `${dst}.restore.tmp`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dst);
  // Remove stale WAL/SHM files from before restore so SQLite reads the restored image cleanly.
  for (const ext of ['-wal', '-shm']) {
    const f = `${dst}${ext}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  return { restored: dst, safetyCopy };
}

/** Detect legacy Python SQLite DB honestly without fabricating recovery. */
export function detectLegacyPythonSqlite(rootDir = process.cwd()): { found: boolean; paths: string[] } {
  const candidates = [
    path.join(rootDir, 'data', 'sales_agent.db'),
    path.join(rootDir, 'data', 'saathi.db'),
    path.join(rootDir, 'data', 'saathi.sqlite3'),
    path.join(rootDir, 'MSG_Saathi_Sales_Agent', 'data', 'sales_agent.db'),
    path.join(rootDir, 'MSG_Saathi_Sales_Agent', 'data', 'saathi.sqlite3'),
  ];
  const found = candidates.filter((p) => fs.existsSync(p));
  return { found: found.length > 0, paths: found };
}
