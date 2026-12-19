import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Config } from '../src/config.js';
import { DB } from '../src/db.js';
import { draftForLead } from '../src/messaging.js';
import type { SmtpTransport } from '../src/router.js';
import { BackgroundWorker, computeBackoffMs, nextUtcMidnightMs } from '../src/worker.js';

function makeEnv(extra: Record<string, string> = {}) {
  return {
    GLOBAL_REPLY_TO: 'company.msg21@gmail.com',
    WHATSAPP_ENABLED: 'false',
    LIVE_SEND: 'false',
    AUTO_SEND: 'false',
    CAMPAIGN_APPROVED: 'false',
    DRAFT_MODE: 'template',
    DISCOVERY_PROVIDER: 'csv',
    SMTP_PROFILES_JSON: JSON.stringify([
      {
        id: 'sender1',
        prefix: 'S1',
        provider: 'smtp',
        purpose: 'Salon outreach',
        categories: ['salon'],
        dailyCap: 5,
        verifiedDomain: 'msgsaathi.example',
      },
    ]),
    S1_SMTP_HOST: 'smtp.msgsaathi.example',
    S1_SMTP_PORT: '587',
    S1_SMTP_MODE: 'starttls',
    S1_SMTP_USER: 'mailer',
    S1_SMTP_PASSWORD: 'super-secret-smtp-password',
    S1_FROM_EMAIL: 'sales@msgsaathi.example',
    ...extra,
  };
}

function makeConsentedLead(db: DB, idx: number, category = 'salon') {
  const { id } = db.add({
    company: `Worker Biz ${idx}`,
    city: 'Patna',
    category,
    email: `owner${idx}@worker.example`,
    phone: `+9198000002${String(idx).padStart(2, '0')}`,
    source_url: `https://www.openstreetmap.org/node/${900 + idx}`,
    signal: 'website_unlisted',
    evidence: 'OSM listing',
  });
  db.consent(id!, 'email', 'Verified opt-in 2026-12-19 scope: email demo');
  return db.getLead(id!)!;
}

test('lifecycle transitions, single-instance guard, status fields, and sanitized logs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-p04-life-'));
  const stateFile = path.join(tmpDir, 'state.json');
  let clock = Date.parse('2026-12-19T12:00:00Z');
  try {
    const db = new DB();
    const cfg = new Config(makeEnv({ GEMINI_API_KEY: 'AIzaTestSecretKeyValue12345' }));
    const worker = new BackgroundWorker(db, {
      getConfig: () => cfg,
      stateFile,
      nowFn: () => clock,
      tickPollMs: 60_000,
    });

    assert.equal(worker.state, 'STOPPED');
    const st0 = worker.getStatus();
    assert.equal(st0.schedules.discovery.intervalSeconds, 900);
    assert.equal(st0.schedules.research.intervalSeconds, 900);
    assert.equal(st0.schedules.drafting.intervalSeconds, 600);
    assert.equal(st0.schedules.delivery.intervalSeconds, 300);
    assert.equal(st0.nextScheduledAction, null);

    // Start and verify duplicate start does not create another instance.
    const r1 = worker.start();
    assert.equal(r1.state, 'RUNNING');
    assert.equal(r1.alreadyRunning, false);
    const r2 = worker.start();
    assert.equal(r2.state, 'RUNNING');
    assert.equal(r2.alreadyRunning, true);

    clock += 12_000;
    const stRun = worker.getStatus();
    assert.equal(stRun.uptimeSeconds, 12);
    assert.ok(stRun.lastActivityAt);
    assert.ok(stRun.nextScheduledAction);

    // Pause -> Resume -> Graceful stop.
    assert.equal(worker.pause().state, 'PAUSED');
    assert.equal(worker.getStatus().nextScheduledAction, null);
    assert.equal(worker.resume().state, 'RUNNING');
    assert.equal((await worker.stop()).state, 'STOPPED');
    assert.ok(worker.getStatus().stoppedAt);

    // Verify no secrets ever appear in status or persisted state.
    const statusText = JSON.stringify(worker.getStatus());
    const stateText = fs.readFileSync(stateFile, 'utf-8');
    for (const secret of ['AIzaTestSecretKeyValue12345', 'super-secret-smtp-password']) {
      assert.ok(!statusText.includes(secret));
      assert.ok(!stateText.includes(secret));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('prevents overlapping cycles and aborts dispatch immediately on pause', async () => {
  const clock = Date.parse('2026-12-19T12:00:00Z');
  const db = new DB();
  const cfg = new Config(
    makeEnv({
      LIVE_SEND: 'true',
      AUTO_SEND: 'true',
      CAMPAIGN_APPROVED: 'true',
      SEND_INTERVAL_SECONDS: '0',
      DAILY_SEND_CAP: '10',
    }),
  );

  const l1 = makeConsentedLead(db, 1);
  const l2 = makeConsentedLead(db, 2);
  await draftForLead(db, cfg, l1);
  await draftForLead(db, cfg, l2);

  let releaseFirstSend!: () => void;
  const firstSendStarted = new Promise<void>((resolve) => {
    releaseFirstSend = resolve;
  });
  let finishFirstSend!: () => void;
  const firstSendGate = new Promise<void>((resolve) => {
    finishFirstSend = resolve;
  });

  const sentTo: string[] = [];
  let worker!: BackgroundWorker;
  const smtpTransport: SmtpTransport = {
    async verify() {
      return { ok: true };
    },
    async send(_resolved, msg) {
      sentTo.push(msg.to);
      if (sentTo.length === 1) {
        releaseFirstSend();
        await firstSendGate;
      }
      return { outcome: 'accepted', remoteId: `id-${sentTo.length}` };
    },
  };

  worker = new BackgroundWorker(db, {
    getConfig: () => cfg,
    nowFn: () => clock,
    tickPollMs: 60_000,
    smtpTransport,
  });

  // Push non-delivery tasks into the future so tick() selects delivery.
  worker.schedules.discovery.nextRunAt = clock + 600_000;
  worker.schedules.research.nextRunAt = clock + 600_000;
  worker.schedules.drafting.nextRunAt = clock + 600_000;
  worker.schedules.delivery.nextRunAt = clock;

  worker.start();
  const tickPromise = worker.tick();
  await firstSendStarted;

  // Concurrent tick while delivery is in flight must be skipped (mutex).
  const overlap = await worker.tick();
  assert.equal(overlap.ran, null);
  assert.equal(overlap.skippedReason, 'busy:delivery');

  // Pause mid-dispatch; second lead must NOT be sent.
  worker.pause();
  finishFirstSend();
  const done = await tickPromise;
  assert.equal(done.ran, 'delivery');
  assert.deepEqual(sentTo, [l1.email]);
  assert.equal(worker.state, 'PAUSED');

  await worker.stop();
});

test('waits until UTC midnight reset on quota exhaustion and respects safeguard holds', async () => {
  const clock = Date.parse('2026-12-19T14:30:00Z');
  const expectedReset = nextUtcMidnightMs(clock);
  assert.equal(expectedReset, Date.parse('2026-12-20T00:00:00Z'));

  // Safeguard hold when LIVE_SEND is false.
  const holdDb = new DB();
  const holdCfg = new Config(makeEnv({ LIVE_SEND: 'false', AUTO_SEND: 'true', CAMPAIGN_APPROVED: 'true' }));
  const holdWorker = new BackgroundWorker(holdDb, {
    getConfig: () => holdCfg,
    nowFn: () => clock,
    tickPollMs: 60_000,
  });
  holdWorker.schedules.discovery.nextRunAt = clock + 600_000;
  holdWorker.schedules.research.nextRunAt = clock + 600_000;
  holdWorker.schedules.drafting.nextRunAt = clock + 600_000;
  holdWorker.schedules.delivery.nextRunAt = clock;
  holdWorker.start();
  await holdWorker.tick();
  assert.match(holdWorker.schedules.delivery.lastResult, /safeguard hold/i);
  await holdWorker.stop();

  // Quota exhaustion jumps nextRunAt to UTC midnight instead of now + 300s.
  const db = new DB();
  const cfg = new Config(
    makeEnv({
      LIVE_SEND: 'true',
      AUTO_SEND: 'true',
      CAMPAIGN_APPROVED: 'true',
      DAILY_SEND_CAP: '1',
      SEND_INTERVAL_SECONDS: '300',
    }),
  );
  const l1 = makeConsentedLead(db, 10);
  await draftForLead(db, cfg, l1);

  const smtpTransport: SmtpTransport = {
    async verify() {
      return { ok: true };
    },
    async send() {
      return { outcome: 'accepted', remoteId: 'quota-1' };
    },
  };

  const worker = new BackgroundWorker(db, {
    getConfig: () => cfg,
    nowFn: () => clock,
    tickPollMs: 60_000,
    smtpTransport,
  });
  worker.schedules.discovery.nextRunAt = clock + 600_000;
  worker.schedules.research.nextRunAt = clock + 600_000;
  worker.schedules.drafting.nextRunAt = clock + 600_000;
  worker.schedules.delivery.nextRunAt = clock;

  worker.start();
  await worker.tick();
  assert.equal(worker.schedules.delivery.nextRunAt, expectedReset);
  assert.match(worker.schedules.delivery.lastResult, /UTC reset/i);
  assert.equal(db.quotaCounts.global.get('2026-12-19'), 1);
  await worker.stop();
});

test('applies bounded exponential backoff on transient errors without entering ERROR state', async () => {
  assert.equal(computeBackoffMs(1, 30_000, 120_000), 30_000);
  assert.equal(computeBackoffMs(2, 30_000, 120_000), 60_000);
  assert.equal(computeBackoffMs(3, 30_000, 120_000), 120_000);
  assert.equal(computeBackoffMs(10, 30_000, 120_000), 120_000);

  let clock = Date.parse('2026-12-19T12:00:00Z');
  const db = new DB();
  const cfg = new Config(
    makeEnv({
      DISCOVERY_PROVIDER: 'overpass',
      OVERPASS_URL: 'https://overpass.example/api/interpreter',
      OVERPASS_BBOX: '25.55,85.05,25.65,85.15',
      OSM_CATEGORY: 'salon',
    }),
  );

  const worker = new BackgroundWorker(db, {
    getConfig: () => cfg,
    nowFn: () => clock,
    tickPollMs: 60_000,
    baseBackoffMs: 30_000,
    maxBackoffMs: 120_000,
    overpass: {
      fetchFn: async () => {
        throw new Error('HTTP 503 network timeout');
      },
      minIntervalMs: 0,
    },
  });
  worker.schedules.research.nextRunAt = clock + 900_000;
  worker.schedules.drafting.nextRunAt = clock + 900_000;
  worker.schedules.delivery.nextRunAt = clock + 900_000;

  worker.start();
  await worker.tick();
  assert.equal(worker.state, 'RUNNING');
  assert.equal(worker.schedules.discovery.failures, 1);
  assert.equal(worker.schedules.discovery.backoffUntil, clock + 30_000);

  // Advance past backoff #1; second failure doubles backoff to 60s.
  clock += 31_000;
  await worker.tick();
  assert.equal(worker.schedules.discovery.failures, 2);
  assert.equal(worker.schedules.discovery.backoffUntil, clock + 60_000);
  await worker.stop();
});

test('recovers safely after restart, marks interrupted sending messages uncertain, and prevents duplicate sends', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-p04-rec-'));
  const stateFile = path.join(tmpDir, 'state.json');
  const clock = Date.parse('2026-12-19T16:00:00Z');
  try {
    const db = new DB();
    const lead = makeConsentedLead(db, 20);
    db.insertMessage({
      lead_id: lead.id,
      channel: 'email',
      kind: 'intro',
      subject: 'Intro',
      body: 'Body',
      status: 'sending',
      approved: 1,
      mode: 'template',
    });
    db.workerSnapshot = {
      state: 'RUNNING',
      lastActivityAt: '2026-12-19T15:59:00+00:00',
      schedules: {
        discovery: { intervalSeconds: 900, lastRunAt: '2026-12-19T15:50:00+00:00', nextRunAt: clock + 600_000, failures: 0, backoffUntil: null, lastResult: 'ok' },
        research: { intervalSeconds: 900, lastRunAt: null, nextRunAt: clock + 600_000, failures: 0, backoffUntil: null, lastResult: 'idle' },
        drafting: { intervalSeconds: 600, lastRunAt: null, nextRunAt: clock + 600_000, failures: 0, backoffUntil: null, lastResult: 'idle' },
        delivery: { intervalSeconds: 300, lastRunAt: null, nextRunAt: clock, failures: 0, backoffUntil: null, lastResult: 'idle' },
      },
      logs: [{ ts: '2026-12-19T15:59:00+00:00', level: 'info', task: 'lifecycle', message: 'prior run' }],
    };
    db.saveState(stateFile);

    // Reload into a fresh DB + BackgroundWorker.
    const reloaded = new DB();
    assert.equal(reloaded.loadState(stateFile), true);
    let sendCalls = 0;
    const smtpTransport: SmtpTransport = {
      async verify() {
        return { ok: true };
      },
      async send() {
        sendCalls += 1;
        return { outcome: 'accepted' };
      },
    };
    const cfg = new Config(
      makeEnv({
        LIVE_SEND: 'true',
        AUTO_SEND: 'true',
        CAMPAIGN_APPROVED: 'true',
      }),
    );
    const worker = new BackgroundWorker(reloaded, {
      getConfig: () => cfg,
      stateFile,
      nowFn: () => clock,
      tickPollMs: 60_000,
      smtpTransport,
    });

    // Interrupted `sending` message must become `uncertain` and never be auto-retried.
    assert.equal(reloaded.messages[0]!.status, 'uncertain');
    assert.equal(worker.schedules.discovery.lastResult, 'ok');
    assert.ok(worker.logs.some((l) => l.message.includes('prior run')));

    // Auto-resume restarts the worker from previous RUNNING snapshot.
    worker.recoverOnStartup(true);
    assert.equal(worker.state, 'RUNNING');

    // Delivery tick must NOT re-send the uncertain message.
    await worker.tick();
    assert.equal(sendCalls, 0);
    assert.equal(reloaded.messages[0]!.status, 'uncertain');

    await worker.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
