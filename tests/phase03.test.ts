import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Config } from '../src/config.js';
import { DB } from '../src/db.js';
import { dispatchMessages, draftForLead } from '../src/messaging.js';
import { computeMetrics } from '../src/report.js';
import {
  DEFAULT_GLOBAL_DAILY_CAP,
  DEFAULT_SEND_INTERVAL_SECONDS,
  SmtpRouter,
  type SmtpTransport,
} from '../src/router.js';

function makeProfilesJson(count = 2) {
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `sender${i}`,
      prefix: `S${i}`,
      provider: i === 1 ? 'brevo' : 'smtp',
      purpose: i === 1 ? 'Salon outreach' : 'Agency partnerships',
      categories: i === 1 ? ['salon'] : ['agency'],
      dailyCap: i === 1 ? 1 : 2,
      verifiedDomain: 'msgsaathi.example',
    });
  }
  return JSON.stringify(list);
}

function makeEnv(extra: Record<string, string> = {}) {
  return {
    GLOBAL_REPLY_TO: 'company.msg21@gmail.com',
    WHATSAPP_ENABLED: 'false',
    LIVE_SEND: 'true',
    CAMPAIGN_APPROVED: 'true',
    SMTP_PROFILES_JSON: makeProfilesJson(2),
    S1_SMTP_HOST: 'smtp-relay.brevo.com',
    S1_SMTP_PORT: '587',
    S1_SMTP_MODE: 'starttls',
    S1_SMTP_USER: 'brevo-user',
    S1_SMTP_PASSWORD: 'brevo-secret-password',
    S1_FROM_EMAIL: 'sales@msgsaathi.example',
    S2_SMTP_HOST: 'smtp.msgsaathi.example',
    S2_SMTP_PORT: '465',
    S2_SMTP_MODE: 'ssl',
    S2_SMTP_USER: 'domain-user',
    S2_SMTP_PASSWORD: 'domain-secret-password',
    S2_FROM_EMAIL: 'partners@msgsaathi.example',
    ...extra,
  };
}

function makeConsentedLead(db: DB, idx: number, category = 'salon') {
  const { id } = db.add({
    company: `Business ${idx}`,
    city: 'Patna',
    category,
    email: `owner${idx}@client.example`,
    phone: `+9198000001${String(idx).padStart(2, '0')}`,
    source_url: `https://www.openstreetmap.org/node/${500 + idx}`,
    signal: 'website_unlisted',
    evidence: 'OSM listing',
  });
  db.consent(id!, 'email', 'Verified opt-in 2026-12-19 scope: email demo');
  return db.getLead(id!)!;
}

test('defaults global cap to 30, interval to 300s, supports up to 7 profiles, and enforces global Reply-To + domain check', () => {
  const baseRouter = new SmtpRouter(new Config({}));
  assert.equal(baseRouter.globalDailyCap, DEFAULT_GLOBAL_DAILY_CAP);
  assert.equal(baseRouter.globalDailyCap, 30);
  assert.equal(baseRouter.sendIntervalSeconds, DEFAULT_SEND_INTERVAL_SECONDS);
  assert.equal(baseRouter.sendIntervalSeconds, 300);

  // Reject > 7 SMTP profiles.
  const eight = Array.from({ length: 8 }, (_, i) => ({
    id: `s${i + 1}`,
    prefix: `S${i + 1}`,
    provider: 'smtp',
    purpose: 'test',
  }));
  assert.throws(() => new SmtpRouter(new Config({ SMTP_PROFILES_JSON: JSON.stringify(eight) })));

  // Global Reply-To & verified domain enforced.
  const router = new SmtpRouter(new Config(makeEnv()));
  const s1 = router.resolveProfile('sender1');
  assert.equal(s1.replyTo, 'company.msg21@gmail.com');
  assert.equal(s1.mode, 'starttls');
  assert.equal(s1.provider, 'brevo');

  // Mismatched domain rejected.
  const badDomainRouter = new SmtpRouter(new Config(makeEnv({ S1_FROM_EMAIL: 'fake@other.org' })));
  assert.throws(() => badDomainRouter.resolveProfile('sender1'));

  // Status never exposes passwords.
  const statusJson = JSON.stringify(router.status(new DB()));
  assert.ok(!statusJson.includes('brevo-secret-password'));
  assert.ok(!statusJson.includes('domain-secret-password'));
});

test('verifies SMTP connection and auth without sending any email', async () => {
  const router = new SmtpRouter(new Config(makeEnv()));
  let verified = 0;
  let sent = 0;
  const transport: SmtpTransport = {
    async verify(cfg) {
      verified += 1;
      assert.equal(cfg.host, 'smtp-relay.brevo.com');
      return { ok: true };
    },
    async send() {
      sent += 1;
      return { outcome: 'accepted' };
    },
  };
  const out = await router.verifyProfile('sender1', transport);
  assert.equal(out.ok, true);
  assert.equal(verified, 1);
  assert.equal(sent, 0);
});

test('enforces quotas, 300s interval, pauses without rotating, and persists state across restarts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-p03-'));
  const stateFile = path.join(tmpDir, 'state.json');
  try {
    const db = new DB();
    const cfg = new Config(makeEnv({ SEND_INTERVAL_SECONDS: '300', STATE_FILE: stateFile }));
    const router = new SmtpRouter(cfg);

    const l1 = makeConsentedLead(db, 1, 'salon');
    const l2 = makeConsentedLead(db, 2, 'salon');
    const l3 = makeConsentedLead(db, 3, 'agency');
    for (const l of [l1, l2, l3]) await draftForLead(db, cfg, l);

    const sentFrom: string[] = [];
    const transport: SmtpTransport = {
      async verify() {
        return { ok: true };
      },
      async send(resolved) {
        sentFrom.push(resolved.id);
        return { outcome: 'accepted', remoteId: 'msg-1' };
      },
    };

    const t0 = Date.parse('2026-12-19T10:00:00Z');
    // First send succeeds via sender1 (salon -> brevo, dailyCap=1).
    const count1 = await dispatchMessages(db, cfg, true, { transport, router, stateFile, nowMs: t0 });
    assert.equal(count1, 1);
    assert.deepEqual(sentFrom, ['sender1']);

    // Immediate retry within 300s is blocked by interval; no account rotation occurs.
    const countTooSoon = await dispatchMessages(db, cfg, true, { transport, router, stateFile, nowMs: t0 + 60_000 });
    assert.equal(countTooSoon, 0);
    assert.deepEqual(sentFrom, ['sender1']);

    // After 300s, sender1 dailyCap=1 pauses sender:sender1; agency lead uses sender2 (its assigned purpose).
    const countAfter = await dispatchMessages(db, cfg, true, { transport, router, stateFile, nowMs: t0 + 301_000 });
    assert.equal(countAfter, 1);
    assert.deepEqual(sentFrom, ['sender1', 'sender2']);
    assert.ok(db.pausedQueues.has('sender:sender1'));

    // Sender lock prevents rotating l1 to sender2.
    assert.throws(() => router.assign(db, l1.id, 'sender2'));

    // Persist and restore across simulated restart — no secrets in state file.
    const rawState = fs.readFileSync(stateFile, 'utf-8');
    assert.ok(!rawState.includes('brevo-secret-password'));
    assert.ok(!rawState.includes('domain-secret-password'));

    const restored = new DB();
    assert.equal(restored.loadState(stateFile), true);
    assert.equal(restored.quotaCounts.global.get('2026-12-19'), 2);
    assert.equal(restored.quotaCounts.sender.get('2026-12-19:sender1'), 1);
    assert.ok(restored.pausedQueues.has('sender:sender1'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tracks accepted, failed, bounced, and uncertain delivery states and prevents cross-channel duplicate intros', async () => {
  const db = new DB();
  const cfg = new Config(makeEnv({ SEND_INTERVAL_SECONDS: '0', DAILY_SEND_CAP: '30' }));
  const router = new SmtpRouter(cfg);

  const lBounce = makeConsentedLead(db, 10, 'agency');
  const lFail = makeConsentedLead(db, 11, 'agency');
  const lUncertain = makeConsentedLead(db, 12, 'agency');
  for (const l of [lBounce, lFail, lUncertain]) {
    await draftForLead(db, cfg, l);
    router.assign(db, l.id, 'sender2');
  }
  // Raise sender2 cap for this test so all three outcomes are exercised.
  router.profiles.get('sender2')!.dailyCap = 5;

  let step = 0;
  const transport: SmtpTransport = {
    async verify() {
      return { ok: true };
    },
    async send() {
      step += 1;
      if (step === 1) return { outcome: 'bounced', code: '550', error: 'No such user' };
      if (step === 2) return { outcome: 'failed', code: '500', error: 'Temp failure' };
      return { outcome: 'uncertain', code: 'ETIMEDOUT', error: 'Socket timeout' };
    },
  };

  const sent = await dispatchMessages(db, cfg, true, { transport, router });
  assert.equal(sent, 0);
  const metrics = computeMetrics(db, cfg);
  assert.equal(metrics.bounced_sends, 1);
  assert.equal(metrics.failed_sends, 1);
  assert.equal(metrics.uncertain_sends, 1);

  // Even if a future WhatsApp intro draft is approved for lBounce, cross-channel intro dedup blocks it.
  db.consent(lBounce.id, 'whatsapp', 'Verified opt-in 2026-12-19 scope: wa intro');
  db.insertMessage({
    lead_id: lBounce.id,
    channel: 'whatsapp',
    kind: 'intro',
    subject: 'WA Intro',
    body: 'Template',
    status: 'approved',
    approved: 1,
    mode: 'template',
  });
  const waCfg = new Config(makeEnv({ WHATSAPP_ENABLED: 'true', SEND_INTERVAL_SECONDS: '0' }));
  let waFetchCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    waFetchCalled = true;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await dispatchMessages(db, waCfg, true, { transport, router });
    assert.equal(waFetchCalled, false, 'duplicate intro across email/WhatsApp must be blocked');
  } finally {
    globalThis.fetch = origFetch;
  }
});
