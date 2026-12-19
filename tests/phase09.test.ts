/**
 * Phase 09 regression tests — Durable SQLite persistence, atomic reservations/quotas,
 * backup/restore, crash recovery, centralized Gmail OAuth HTTPS reply sync,
 * production readiness diagnostics, credential scan, and MX Linux deployment scripts.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Config } from '../src/config.js';
import { renderControlDashboardHtml } from '../src/dashboard.js';
import { DB } from '../src/db.js';
import { createEmptyGmailState, GMAIL_SCOPES, syncGmailReplies } from '../src/gmail.js';
import { buildReadinessReport, scanCredentialExposure } from '../src/readiness.js';
import { restoreSqliteBackup, SqliteStore } from '../src/sqliteStore.js';
import { BackgroundWorker } from '../src/worker.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'msg-p9-'));
}

test('SQLite persistence round-trip preserves all CRM, quota, cache, auth, and worker records', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'test.sqlite3');
  try {
    const db = new DB();
    const store = new SqliteStore(dbPath);
    db.sqliteStore = store;

    const { id } = db.add({
      company: 'Durable Dental',
      city: 'Patna',
      category: 'clinic',
      email: 'desk@dental.example',
      phone: '+919876543210',
      source_url: 'https://example.test/dental',
      signal: 'website_issue_verified',
      evidence: 'Verified broken booking link',
    });
    assert.ok(id);
    db.consent(id, 'email', 'Explicit email opt-in recorded');
    db.routes.set(`${id}:email`, 'brevo1');
    db.insertMessage({
      lead_id: id,
      channel: 'email',
      kind: 'intro',
      subject: 'Hello',
      body: 'Intro body',
      status: 'approved',
      approved: 1,
      mode: 'template',
      sender_profile: 'brevo1',
    });
    db.quotaCounts.global.set('2026-12-19', 4);
    db.quotaCounts.sender.set('2026-12-19:brevo1', 2);
    db.waQuota.waba.set('2026-12-19:11111', 1);
    db.aiCache.set('k1', {
      key: 'k1',
      task: 'research',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      content: 'cached note',
      created_at: '2026-12-19T00:00:00+00:00',
    });
    db.settingsOverrides = { globalDailyCap: 25 };
    db.adminAuth = { salt: 'salt1', hash: 'hash1', updatedAt: '2026-12-19T00:00:00+00:00' };
    db.workerSnapshot = { state: 'PAUSED' };
    db.saveState(dbPath);
    store.close();

    // Reload into a brand-new DB instance
    const db2 = new DB();
    assert.equal(db2.loadState(dbPath), true);
    assert.equal(db2.leads.length, 1);
    assert.equal(db2.leads[0].company, 'Durable Dental');
    assert.equal(db2.messages.length, 1);
    assert.equal(db2.routes.get(`${id}:email`), 'brevo1');
    assert.equal(db2.quotaCounts.global.get('2026-12-19'), 4);
    assert.equal(db2.quotaCounts.sender.get('2026-12-19:brevo1'), 2);
    assert.equal(db2.waQuota.waba.get('2026-12-19:11111'), 1);
    assert.equal(db2.aiCache.get('k1')?.content, 'cached note');
    assert.equal(db2.settingsOverrides.globalDailyCap, 25);
    assert.equal(db2.adminAuth?.hash, 'hash1');
    assert.deepEqual(db2.workerSnapshot, { state: 'PAUSED' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotent JSON import preserves existing files and never overwrites non-empty SQLite', () => {
  const dir = tmpDir();
  const jsonPath = path.join(dir, 'state.json');
  const dbPath = path.join(dir, 'migrated.sqlite3');
  try {
    const legacy = new DB();
    legacy.add({ company: 'Legacy Co', city: 'Patna', email: 'a@legacy.example' });
    legacy.saveJsonState(jsonPath);

    const store = new SqliteStore(dbPath);
    const target = new DB();
    const first = store.importJsonIdempotent(jsonPath, target);
    assert.equal(first.imported, true);
    assert.ok(fs.existsSync(jsonPath), 'Source JSON file must never be deleted');

    const second = store.importJsonIdempotent(jsonPath, new DB());
    assert.equal(second.imported, false);
    assert.equal(store.healthCheck().leads, 1);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('atomic message reservation, transactional quota accounting, crash recovery, and backup/restore', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'ops.sqlite3');
  const backupPath = path.join(dir, 'backups', 'snap.sqlite3');
  try {
    const db = new DB();
    const store = new SqliteStore(dbPath);
    db.sqliteStore = store;

    const { id } = db.add({ company: 'Atomic Biz', city: 'Patna', email: 'hi@atomic.example' });
    assert.ok(id);
    db.insertMessage({
      lead_id: id,
      channel: 'email',
      kind: 'intro',
      subject: 'Hi',
      body: 'Body',
      status: 'approved',
      approved: 1,
      mode: 'template',
    });
    db.saveState(dbPath);

    // Atomic reservation succeeds strictly once
    assert.equal(store.reserveMessage(db.messages[0].id, 'worker-1'), true);
    assert.equal(store.reserveMessage(db.messages[0].id, 'worker-2'), false);

    // Crash recovery turns interrupted `sending` into `uncertain`
    assert.equal(store.recoverInterruptedSends(), 1);
    const recoveredDb = new DB();
    store.loadIntoDb(recoveredDb);
    assert.equal(recoveredDb.messages[0].status, 'uncertain');

    // Transactional quota stops at exact cap
    assert.deepEqual(store.tryConsumeQuota('global', '2026-12-19', 2), { ok: true, count: 1 });
    assert.deepEqual(store.tryConsumeQuota('global', '2026-12-19', 2), { ok: true, count: 2 });
    assert.deepEqual(store.tryConsumeQuota('global', '2026-12-19', 2), { ok: false, count: 2 });

    // Online backup and integrity-checked restore
    const bak = store.backupTo(backupPath);
    assert.ok(bak.bytes > 0);
    store.close();

    // Corrupt backup must be rejected
    const badBak = path.join(dir, 'corrupt.sqlite3');
    fs.writeFileSync(badBak, 'not a sqlite database');
    assert.throws(() => restoreSqliteBackup(badBak, dbPath));

    // Restore valid backup keeps pre-restore safety copy
    const restored = restoreSqliteBackup(backupPath, dbPath);
    assert.ok(restored.safetyCopy && fs.existsSync(restored.safetyCopy));
    const check = new SqliteStore(dbPath);
    assert.equal(check.healthCheck().ok, true);
    assert.equal(check.healthCheck().leads, 1);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gmail OAuth inbox sync uses minimum read-only scope, matches headers, deduplicates, and stops follow-ups', async () => {
  assert.deepEqual(GMAIL_SCOPES, ['https://www.googleapis.com/auth/gmail.readonly']);
  const db = new DB();
  const cfg = new Config({
    GMAIL_REPLY_TO_INBOX: 'replies@msgsaathi.example',
    LIVE_SEND: 'false',
    AUTO_SEND: 'false',
    CAMPAIGN_APPROVED: 'false',
    WHATSAPP_ENABLED: 'false',
  });
  const { id } = db.add({
    company: 'Inbox Lead',
    city: 'Patna',
    email: 'owner@inboxlead.example',
    phone: '+919876543222',
  });
  assert.ok(id);
  db.consent(id, 'email', 'Explicit email opt-in recorded');
  db.insertMessage({
    lead_id: id,
    channel: 'email',
    kind: 'intro',
    subject: 'Intro',
    body: 'Hello',
    status: 'sent',
    approved: 1,
    mode: 'template',
  });
  db.messages[0].remote_id = '<out-123@msgsaathi.example>';
  db.insertMessage({
    lead_id: id,
    channel: 'email',
    kind: 'followup',
    subject: 'FU',
    body: 'Follow up',
    status: 'draft',
    approved: 0,
    mode: 'template',
  });

  // 1. Unauthorized token must NEVER claim active
  const state = createEmptyGmailState();
  const unauth = await syncGmailReplies(db, cfg, 'bad-tok', state, {
    fetchFn: (async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })) as typeof fetch,
  });
  assert.equal(unauth.ok, false);
  assert.equal(state.authorized, false);

  // 2. Authorized inbox matches by In-Reply-To, cancels follow-up, deduplicates replay
  const b64Body = Buffer.from('Interested, please send details!', 'utf-8').toString('base64url');
  const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'replies@msgsaathi.example' }), { status: 200 });
    }
    if (url.includes('/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'gm1' }] }), { status: 200 });
    }
    if (url.includes('/messages/gm1')) {
      return new Response(
        JSON.stringify({
          id: 'gm1',
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'Owner <owner@inboxlead.example>' },
              { name: 'Message-ID', value: '<reply-1@inboxlead.example>' },
              { name: 'In-Reply-To', value: '<out-123@msgsaathi.example>' },
            ],
            body: { data: b64Body },
          },
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const sync1 = await syncGmailReplies(db, cfg, 'good-tok', state, { fetchFn: fakeFetch });
  assert.equal(sync1.ok, true);
  assert.equal(sync1.authorized, true);
  assert.equal(sync1.lastMatched, 1);
  assert.equal(db.messages[1].status, 'cancelled', 'Follow-up must stop when Gmail reply arrives');
  assert.equal(db.replies.length, 1);

  const sync2 = await syncGmailReplies(db, cfg, 'good-tok', state, { fetchFn: fakeFetch });
  assert.equal(sync2.lastMatched, 0);
  assert.equal(sync2.lastDuplicates, 1);
  assert.equal(db.replies.length, 1);
});

test('production readiness reports 15 independent checks, refuses false READY, and passes credential scan', () => {
  const db = new DB();
  const cfg = new Config({
    LIVE_SEND: 'false',
    AUTO_SEND: 'false',
    CAMPAIGN_APPROVED: 'false',
    WHATSAPP_ENABLED: 'false',
  });
  const worker = new BackgroundWorker(db, { getConfig: () => cfg });
  const report = buildReadinessReport({ db, cfg, worker });

  assert.equal(report.checks.length, 15);
  assert.equal(report.overallReady, false, 'Must not report READY when external integrations are unconfigured');
  assert.equal(report.safetyFlags.LIVE_SEND, false);
  assert.equal(report.safetyFlags.AUTO_SEND, false);
  assert.equal(report.safetyFlags.CAMPAIGN_APPROVED, false);
  assert.equal(report.safetyFlags.WHATSAPP_ENABLED, false);
  for (const ch of report.checks) {
    assert.ok(['READY', 'NOT_CONFIGURED', 'FAILED', 'NOT_TESTED'].includes(ch.status));
  }

  const scan = scanCredentialExposure();
  assert.equal(scan.clean, true, `Credential scan flagged: ${scan.filesFlagged.join(', ')}`);

  const html = renderControlDashboardHtml();
  assert.ok(html.includes('Production readiness'));
  assert.ok(html.includes('Sign in with Google'));
  assert.ok(html.includes('/api/gmail/sync'));
  assert.ok(html.includes('/api/db/backup'));
});

test('MX Linux deployment scripts pass bash syntax checks and .env.example keeps safe defaults', () => {
  for (const script of ['setup.sh', 'start.sh', 'stop.sh', 'status.sh', 'backup.sh']) {
    assert.ok(fs.existsSync(script), `${script} missing`);
    execFileSync('bash', ['-n', script]);
  }
  assert.ok(fs.existsSync('SETUP.md'));
  const envEx = fs.readFileSync('.env.example', 'utf-8');
  for (const line of [
    'HOST=127.0.0.1',
    'STATE_FILE=data/msg_saathi.sqlite3',
    'LIVE_SEND=false',
    'AUTO_SEND=false',
    'CAMPAIGN_APPROVED=false',
    'WHATSAPP_ENABLED=false',
    'DAILY_SEND_CAP=30',
    'SEND_INTERVAL_SECONDS=300',
    'DISCOVERY_INTERVAL_SECONDS=900',
    'LLM_RESEARCH_LIMIT=5',
    'LLM_DRAFT_LIMIT=15',
  ]) {
    assert.ok(envEx.includes(line), `.env.example missing ${line}`);
  }
});
