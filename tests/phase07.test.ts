/**
 * Phase 07 regression tests — Official Meta WhatsApp Cloud API integration.
 * Uses strictly offline mocked HTTP responses and signed webhook fixtures (no real messages sent).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Config } from '../src/config.js';
import { renderControlDashboardHtml } from '../src/dashboard.js';
import { DB } from '../src/db.js';
import { dispatchMessages } from '../src/messaging.js';
import {
  createMetaWhatsAppTransport,
  CUSTOMER_WINDOW_MS,
  processWebhookPayload,
  validateWebhookSignature,
  verifyWebhookChallenge,
  WhatsAppRouter,
  type WhatsAppTransport,
} from '../src/whatsapp.js';

function signBody(body: string | Buffer, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return `sha256=${sig}`;
}

function makeLead(db: DB, overrides: Partial<{
  company: string;
  email: string;
  phone: string;
  score: number;
  category: string;
  consentWa: boolean;
  consentEmail: boolean;
}> = {}): number {
  const { id } = db.add(
    {
      company: overrides.company ?? 'Apex Clinic',
      city: 'Patna',
      category: overrides.category ?? 'clinic',
      email: overrides.email ?? '',
      phone: overrides.phone ?? '+919876543210',
      source_url: 'https://example.test/clinic',
      signal: 'no_website',
      evidence: 'Verified public listing',
    },
    false,
  );
  const lead = db.getLead(id)!;
  lead.score = overrides.score ?? 85;
  lead.stage = 'qualified';
  if (overrides.consentWa !== false && lead.phone) {
    db.consent(id, 'whatsapp', 'Explicit web form WhatsApp opt-in recorded');
  }
  if (overrides.consentEmail && lead.email) {
    db.consent(id, 'email', 'Explicit web form Email opt-in recorded');
  }
  return id;
}

function baseWaEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    WHATSAPP_ENABLED: 'true',
    LIVE_SEND: 'true',
    CAMPAIGN_APPROVED: 'true',
    AUTO_SEND: 'true',
    DAILY_SEND_CAP: '30',
    WA_WABA_DAILY_CAP: '30',
    WA_MIN_LEAD_SCORE: '75',
    SEND_INTERVAL_SECONDS: '1',
    WA_ACCESS_TOKEN: 'EAAG_SECRET_TOKEN_SHOULD_NEVER_LEAK',
    WA_PHONE_NUMBER_ID: '123456789012345',
    WA_WABA_ID: '987654321098765',
    WA_API_VERSION: 'v21.0',
    WA_TEMPLATE_NAME: 'msg_saathi_intro',
    WA_TEMPLATE_LANGUAGE: 'en_US',
    WA_APP_SECRET: 'app_secret_should_never_leak',
    WA_WEBHOOK_VERIFY_TOKEN: 'verify_token_should_never_leak',
    ...extra,
  };
}

function mockWaTransport(overrides: Partial<WhatsAppTransport> = {}): WhatsAppTransport {
  return {
    async verify() {
      return {
        ok: true,
        displayPhoneNumber: '+91 98765 00001',
        verifiedName: 'MSG Saathi Official',
        qualityRating: 'GREEN',
        messagingLimitTier: 'TIER_1K',
      };
    },
    async sendTemplate() {
      return { outcome: 'accepted', remoteId: 'wamid.TEMPLATE001' };
    },
    async sendText() {
      return { outcome: 'accepted', remoteId: 'wamid.TEXT001' };
    },
    ...overrides,
  };
}

test('multi-number profile validation, max 7 limit, and zero secrets in status()', () => {
  const eightProfiles = Array.from({ length: 8 }, (_, i) => ({
    id: `num${i + 1}`,
    prefix: `WA${i + 1}`,
    purpose: `Line ${i + 1}`,
    dailyCap: 5,
  }));
  assert.throws(
    () => new WhatsAppRouter(new Config({ WA_PROFILES_JSON: JSON.stringify(eightProfiles) })),
    /at most 7/,
  );

  const twoProfiles = [
    {
      id: 'clinics',
      prefix: 'WA1',
      purpose: 'Clinic outreach',
      categories: ['clinic'],
      dailyCap: 10,
      wabaId: '111111111111',
      approvedTemplate: 'clinic_intro',
      templateLanguage: 'en_US',
    },
    {
      id: 'salons',
      prefix: 'WA2',
      purpose: 'Salon outreach',
      categories: ['salon'],
      dailyCap: 10,
      wabaId: '222222222222',
      approvedTemplate: 'salon_intro',
      templateLanguage: 'en_US',
    },
  ];
  const cfg = new Config(
    baseWaEnv({
      WA_PROFILES_JSON: JSON.stringify(twoProfiles),
      WA1_WA_ACCESS_TOKEN: 'TOKEN_ONE_SECRET',
      WA1_WA_PHONE_NUMBER_ID: '100000000001',
      WA2_WA_ACCESS_TOKEN: 'TOKEN_TWO_SECRET',
      WA2_WA_PHONE_NUMBER_ID: '200000000002',
    }),
  );
  const router = new WhatsAppRouter(cfg);
  const db = new DB();
  const statusJson = JSON.stringify(router.status(db));
  assert.ok(!statusJson.includes('TOKEN_ONE_SECRET'));
  assert.ok(!statusJson.includes('TOKEN_TWO_SECRET'));
  assert.ok(!statusJson.includes('app_secret_should_never_leak'));
  assert.ok(!statusJson.includes('verify_token_should_never_leak'));
  assert.equal(router.status(db).profiles.length, 2);

  // Reject non-numeric phone ID and malformed API version
  const badPhoneCfg = new Config(baseWaEnv({ WA_PHONE_NUMBER_ID: 'abc-invalid' }));
  assert.throws(() => new WhatsAppRouter(badPhoneCfg).resolveProfile('primary'), /numeric digits/);

  const badVerCfg = new Config(baseWaEnv({ WA_API_VERSION: 'latest' }));
  assert.throws(() => new WhatsAppRouter(badVerCfg).resolveProfile('primary'), /Invalid WA_API_VERSION/);
});

test('verifyProfile() checks Graph API connectivity without sending messages and pauses RED quality rating', async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const fakeFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    return new Response(
      JSON.stringify({
        display_phone_number: '+91 98765 00001',
        verified_name: 'MSG Saathi',
        quality_rating: 'RED',
        messaging_limit_tier: 'TIER_250',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const db = new DB();
  const cfg = new Config(baseWaEnv());
  const router = new WhatsAppRouter(cfg);
  const res = await router.verifyProfile(db, 'primary', createMetaWhatsAppTransport(fakeFetch));

  assert.equal(res.ok, true);
  assert.equal(res.verifiedName, 'MSG Saathi');
  assert.equal(res.messagingLimitTier, 'TIER_250');
  assert.equal(res.qualityRating, 'RED');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.ok(!calls[0].url.includes('/messages'));
  assert.ok(db.pausedQueues.has('wa:number:primary'), 'RED quality rating should pause number queue');
});

test('dispatch enforces WHATSAPP_ENABLED=false, score gate, opt-in, approved template, and 24h window', async () => {
  // 1. Disabled when WHATSAPP_ENABLED=false
  {
    const db = new DB();
    const leadId = makeLead(db);
    db.insertMessage({
      lead_id: leadId,
      channel: 'whatsapp',
      kind: 'intro',
      subject: '',
      body: 'Template intro',
      status: 'approved',
      approved: 1,
      mode: 'template',
    });
    let sentCalls = 0;
    const sent = await dispatchMessages(db, new Config(baseWaEnv({ WHATSAPP_ENABLED: 'false' })), true, {
      waTransport: mockWaTransport({
        async sendTemplate() {
          sentCalls += 1;
          return { outcome: 'accepted', remoteId: 'wamid.SHOULD_NOT_SEND' };
        },
      }),
    });
    assert.equal(sent, 0);
    assert.equal(sentCalls, 0);
  }

  // 2. Blocks low-score lead (< 75)
  {
    const db = new DB();
    const leadId = makeLead(db, { score: 60 });
    db.insertMessage({
      lead_id: leadId,
      channel: 'whatsapp',
      kind: 'intro',
      subject: '',
      body: 'Template intro',
      status: 'approved',
      approved: 1,
      mode: 'template',
    });
    const sent = await dispatchMessages(db, new Config(baseWaEnv()), true, { waTransport: mockWaTransport() });
    assert.equal(sent, 0);
    assert.ok(db.events.some((e) => e.kind === 'wa_quality_gate'));
  }

  // 3. Blocks missing opt-in
  {
    const db = new DB();
    const leadId = makeLead(db, { consentWa: false });
    db.insertMessage({
      lead_id: leadId,
      channel: 'whatsapp',
      kind: 'intro',
      subject: '',
      body: 'Template intro',
      status: 'approved',
      approved: 1,
      mode: 'template',
    });
    const sent = await dispatchMessages(db, new Config(baseWaEnv()), true, { waTransport: mockWaTransport() });
    assert.equal(sent, 0);
  }

  // 4. Blocks non-template business-initiated message
  {
    const db = new DB();
    const leadId = makeLead(db, { score: 88 });
    db.insertMessage({
      lead_id: leadId,
      channel: 'whatsapp',
      kind: 'intro',
      subject: '',
      body: 'Free-form intro',
      status: 'approved',
      approved: 1,
      mode: 'manual',
    });
    const sent = await dispatchMessages(db, new Config(baseWaEnv()), true, { waTransport: mockWaTransport() });
    assert.equal(sent, 0);
    assert.ok(db.events.some((e) => e.kind === 'wa_template_required'));
  }

  // 5. Blocks free-form reply outside 24h window and allows inside 24h window
  {
    const nowMs = Date.parse('2026-12-19T12:00:00Z');
    const db = new DB();
    const leadId = makeLead(db, { score: 88 });
    db.waInboundAt.set(leadId, nowMs - CUSTOMER_WINDOW_MS - 60_000);
    db.insertMessage({
      lead_id: leadId,
      channel: 'whatsapp',
      kind: 'response',
      subject: '',
      body: 'Thanks for reaching out!',
      status: 'approved',
      approved: 1,
      mode: 'manual',
    });
    const blocked = await dispatchMessages(db, new Config(baseWaEnv()), true, {
      nowMs,
      waTransport: mockWaTransport(),
    });
    assert.equal(blocked, 0);
    assert.ok(db.events.some((e) => e.kind === 'wa_window_closed'));

    // Now simulate recent inbound message inside 24h window
    db.waInboundAt.set(leadId, nowMs - 30 * 60_000);
    const allowed = await dispatchMessages(db, new Config(baseWaEnv()), true, {
      nowMs,
      waTransport: mockWaTransport(),
    });
    assert.equal(allowed, 1);
  }
});

test('prevents duplicate introductions across email and WhatsApp', async () => {
  const db = new DB();
  const leadId = makeLead(db, {
    email: 'owner@clinic.example',
    phone: '+919876543211',
    consentEmail: true,
    consentWa: true,
    score: 90,
  });
  db.insertMessage({
    lead_id: leadId,
    channel: 'email',
    kind: 'intro',
    subject: 'Hello',
    body: 'Already sent email intro',
    status: 'sent',
    approved: 1,
    mode: 'template',
  });
  db.insertMessage({
    lead_id: leadId,
    channel: 'whatsapp',
    kind: 'intro',
    subject: '',
    body: 'Duplicate WA intro',
    status: 'approved',
    approved: 1,
    mode: 'template',
  });
  let waCalled = false;
  const sent = await dispatchMessages(db, new Config(baseWaEnv()), true, {
    waTransport: mockWaTransport({
      async sendTemplate() {
        waCalled = true;
        return { outcome: 'accepted', remoteId: 'wamid.DUP' };
      },
    }),
  });
  assert.equal(sent, 0);
  assert.equal(waCalled, false);
});

test('enforces per-number/WABA/global quotas, pauses on restriction without switching numbers, never retries uncertain', async () => {
  const twoProfiles = [
    { id: 'line_a', prefix: 'WA1', purpose: 'A', dailyCap: 2, wabaId: '5555555555', approvedTemplate: 'intro' },
    { id: 'line_b', prefix: 'WA2', purpose: 'B', dailyCap: 2, wabaId: '5555555555', approvedTemplate: 'intro' },
  ];
  const cfg = new Config(
    baseWaEnv({
      WA_PROFILES_JSON: JSON.stringify(twoProfiles),
      WA1_WA_ACCESS_TOKEN: 'TOK_A',
      WA1_WA_PHONE_NUMBER_ID: '100000000010',
      WA2_WA_ACCESS_TOKEN: 'TOK_B',
      WA2_WA_PHONE_NUMBER_ID: '200000000020',
      WA_WABA_DAILY_CAP: '2',
    }),
  );
  const db = new DB();
  const router = new WhatsAppRouter(cfg);

  const l1 = makeLead(db, { company: 'Clinic One', phone: '+919800000001', score: 90 });
  const l2 = makeLead(db, { company: 'Clinic Two', phone: '+919800000002', score: 90 });
  router.assign(db, l1, 'line_a');
  router.assign(db, l2, 'line_b');

  db.insertMessage({ lead_id: l1, channel: 'whatsapp', kind: 'intro', subject: '', body: 't', status: 'approved', approved: 1, mode: 'template' });
  db.insertMessage({ lead_id: l2, channel: 'whatsapp', kind: 'intro', subject: '', body: 't', status: 'approved', approved: 1, mode: 'template' });

  // Simulate Meta 131048 number restriction on line_a
  const res1 = await dispatchMessages(db, cfg, true, {
    waRouter: router,
    waTransport: mockWaTransport({
      async sendTemplate(c) {
        if (c.id === 'line_a') {
          return { outcome: 'failed', code: '131048', error: 'Spam rate limit hit', restrictScope: 'number' };
        }
        return { outcome: 'uncertain', code: 'TIMEOUT', error: 'Connection timed out' };
      },
    }),
  });
  assert.equal(res1, 0);
  assert.ok(db.pausedQueues.has('wa:number:line_a'));
  assert.equal(db.messages[0].status, 'failed');
  assert.equal(db.messages[1].status, 'uncertain');
  // Attempting to switch line_a lead to line_b after delivery attempt must throw
  assert.throws(() => router.assign(db, l1, 'line_b'), /no switching numbers/);

  // Re-dispatching must NOT auto-retry uncertain delivery
  let retryCalls = 0;
  await dispatchMessages(db, cfg, true, {
    waRouter: router,
    waTransport: mockWaTransport({
      async sendTemplate() {
        retryCalls += 1;
        return { outcome: 'accepted', remoteId: 'wamid.RETRY' };
      },
    }),
  });
  assert.equal(retryCalls, 0);

  // WABA quota is now exhausted (2/2 attempts used)
  const l3 = makeLead(db, { company: 'Clinic Three', phone: '+919800000003', score: 90 });
  router.assign(db, l3, 'line_b');
  const qCheck = router.checkQuota(db, router.resolveProfile('line_b'));
  assert.equal(qCheck.allowed, false);
  assert.equal(qCheck.pauseScope, 'wa:waba:5555555555');
});

test('webhook challenge verification and fail-closed HMAC-SHA256 signature validation', () => {
  const ok = verifyWebhookChallenge(
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'my_token', 'hub.challenge': 'chal_123' },
    'my_token',
  );
  assert.deepEqual(ok, { ok: true, challenge: 'chal_123' });

  const bad = verifyWebhookChallenge(
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'chal_123' },
    'my_token',
  );
  assert.equal(bad.ok, false);

  const missing = verifyWebhookChallenge(
    { 'hub.mode': 'subscribe', 'hub.verify_token': 'my_token', 'hub.challenge': 'chal_123' },
    '',
  );
  assert.equal(missing.ok, false);

  const raw = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [] }));
  const validSig = signBody(raw, 'secret_abc');
  assert.equal(validateWebhookSignature(raw, validSig, 'secret_abc'), true);
  assert.equal(validateWebhookSignature(raw, validSig, 'different_secret'), false);
  assert.equal(validateWebhookSignature(raw, undefined, 'secret_abc'), false);
  assert.equal(validateWebhookSignature(raw, validSig, ''), false);
});

test('webhook processing: inbound replies, STOP opt-out, status progression, replay dedup, and persistence', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-wa-'));
  const statePath = path.join(tmpDir, 'state.json');
  const cfg = new Config(baseWaEnv());
  const db = new DB();
  const leadId = makeLead(db, { phone: '+919876543299', score: 90 });

  db.insertMessage({
    lead_id: leadId,
    channel: 'whatsapp',
    kind: 'intro',
    subject: '',
    body: 'Approved template',
    status: 'sent',
    approved: 1,
    mode: 'template',
  });
  const msg = db.messages[0];
  msg.remote_id = 'wamid.OUT1';
  msg.sender_profile = 'primary';
  msg.wa_delivery_status = 'sent';

  const inboundPayload = {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: 'wamid.IN1',
                  from: '919876543299',
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'Yes, please share pricing details' },
                },
              ],
              statuses: [
                { id: 'wamid.OUT1', status: 'delivered', timestamp: '1700000001' },
                { id: 'wamid.OUT1', status: 'read', timestamp: '1700000002' },
                // Out-of-order stale 'sent' must NOT downgrade 'read'
                { id: 'wamid.OUT1', status: 'sent', timestamp: '1700000000' },
              ],
            },
          },
        ],
      },
    ],
  };

  const first = processWebhookPayload(db, cfg, inboundPayload);
  assert.equal(first.inbound, 1);
  assert.equal(first.statuses, 3);
  assert.equal(db.replies.length, 1);
  assert.equal(db.replies[0].channel, 'whatsapp');
  assert.equal(msg.wa_delivery_status, 'read');

  // Replay exact same webhook payload — must deduplicate completely
  const replay = processWebhookPayload(db, cfg, inboundPayload);
  assert.equal(replay.inbound, 0);
  assert.equal(replay.statuses, 0);
  assert.equal(replay.duplicates, 4);
  assert.equal(db.replies.length, 1);

  // STOP opt-out inbound suppresses lead
  const stopRes = processWebhookPayload(db, cfg, {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                { id: 'wamid.STOP1', from: '919876543299', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STOP' } },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(stopRes.inbound, 1);
  assert.equal(db.getLead(leadId)!.suppression, 1);

  // Failed status with restriction code pauses number queue
  processWebhookPayload(db, cfg, {
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [
                { id: 'wamid.OUT1', status: 'failed', timestamp: '1700000003', errors: [{ code: 131048, title: 'Spam rate limit' }] },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(msg.status, 'failed');
  assert.ok(db.pausedQueues.has('wa:number:primary'));

  // Persistence round-trip preserves replay dedup, inbound timestamp, and status
  db.waQuota.number.set('2026-12-19:primary', 3);
  db.waQuota.waba.set('2026-12-19:987654321098765', 3);
  db.saveState(statePath);

  const reloaded = new DB();
  reloaded.loadState(statePath);
  assert.ok(reloaded.waProcessedEvents.includes('msg:wamid.IN1'));
  assert.equal(reloaded.waQuota.number.get('2026-12-19:primary'), 3);
  assert.equal(reloaded.waQuota.waba.get('2026-12-19:987654321098765'), 3);
  assert.equal(reloaded.messages[0].wa_delivery_status, 'failed');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('dashboard Sender Accounts HTML exposes WhatsApp profiles, metrics, and zero secrets', () => {
  const html = renderControlDashboardHtml();
  assert.ok(html.includes('WhatsApp Business accounts (max 7)'));
  assert.ok(html.includes('/api/whatsapp/status'));
  assert.ok(html.includes('/api/whatsapp/verify'));
  assert.ok(html.includes('/api/whatsapp/resume'));
  assert.ok(html.includes('wa-metrics'));
  assert.ok(html.includes('wa-senders-tbody'));
  assert.ok(!html.includes('EAAG_SECRET_TOKEN'));
  assert.ok(!html.includes('WA_ACCESS_TOKEN'));
});
