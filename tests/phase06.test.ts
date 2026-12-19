import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request, Response } from 'express';
import { AdminAuth } from '../src/auth.js';
import { Config } from '../src/config.js';
import { buildOverview, queryConversations, queryLeads, queryLogs, queryMessages } from '../src/dashboardData.js';
import { DB } from '../src/db.js';
import { renderDashboardHtml } from '../src/report.js';
import { buildEffectiveConfig, describeSettings, validateSettingsPatch } from '../src/settings.js';
import { BackgroundWorker } from '../src/worker.js';

function fakeReq(authHeader?: string): Request {
  return { headers: authHeader ? { authorization: authHeader } : {} } as Request;
}

function fakeRes() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, getStatus: () => statusCode, getBody: () => body };
}

test('admin auth enforces first-run setup, scrypt hashing, Bearer session, logout, and env override', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-p06-auth-'));
  const stateFile = path.join(tmpDir, 'state.json');
  try {
    const db = new DB();
    let envPass = '';
    const auth = new AdminAuth(db, () => new Config(envPass ? { ADMIN_PASSWORD: envPass } : {}), () => db.saveState(stateFile));

    // Needs setup initially.
    assert.equal(auth.status().needsSetup, true);
    assert.equal(auth.setup('short').ok, false);

    // First-run setup creates scrypt hash (never plaintext) and locks itself.
    const setupRes = auth.setup('StrongPass!2026');
    assert.equal(setupRes.ok, true);
    assert.ok(setupRes.token);
    assert.equal(auth.setup('AnotherPass!2026').ok, false);
    const savedRaw = fs.readFileSync(stateFile, 'utf-8');
    assert.ok(!savedRaw.includes('StrongPass!2026'));

    // Middleware denies missing token, allows valid Bearer token.
    let nextCalled = false;
    const denied = fakeRes();
    auth.middleware(fakeReq(), denied.res, () => { nextCalled = true; });
    assert.equal(denied.getStatus(), 401);
    assert.equal(nextCalled, false);

    const allowed = fakeRes();
    auth.middleware(fakeReq(`Bearer ${setupRes.token}`), allowed.res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    // Wrong password rejected; valid login accepted.
    assert.equal(auth.login('WrongPassword').ok, false);
    const loginRes = auth.login('StrongPass!2026');
    assert.equal(loginRes.ok, true);
    assert.ok(loginRes.token);

    // Logout revokes token.
    auth.logout(fakeReq(`Bearer ${loginRes.token}`));
    let afterLogout = false;
    const revoked = fakeRes();
    auth.middleware(fakeReq(`Bearer ${loginRes.token}`), revoked.res, () => { afterLogout = true; });
    assert.equal(revoked.getStatus(), 401);
    assert.equal(afterLogout, false);

    // ADMIN_PASSWORD env var always overrides claimed fallback hash.
    envPass = 'EnvOverride#999';
    assert.equal(auth.source(), 'env');
    assert.equal(auth.login('StrongPass!2026').ok, false);
    assert.equal(auth.login('EnvOverride#999').ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('settings validation enforces bounds and never overrides secrets or safety gates', () => {
  const valid = validateSettingsPatch({
    discoveryIntervalSeconds: 1200,
    sendIntervalSeconds: 300,
    globalDailyCap: 30,
    brevoDailyCap: 20,
    smtpDailyCap: 15,
    senderDailyCap: 10,
    osmCategory: 'salon,clinic',
    targetCity: 'Patna',
    overpassBbox: '25.55,85.05,25.68,85.25',
    llmResearchLimit: 5,
    llmDraftLimit: 15,
    // Attempted dangerous overrides must be ignored.
    LIVE_SEND: true,
    WHATSAPP_ENABLED: true,
    GEMINI_API_KEY: 'injected',
  } as Record<string, unknown>);

  assert.equal(valid.discoveryIntervalSeconds, 1200);
  assert.equal(valid.globalDailyCap, 30);
  assert.equal((valid as Record<string, unknown>).LIVE_SEND, undefined);
  assert.equal((valid as Record<string, unknown>).GEMINI_API_KEY, undefined);

  // Out-of-range / invalid values rejected.
  assert.throws(() => validateSettingsPatch({ sendIntervalSeconds: 0 }));
  assert.throws(() => validateSettingsPatch({ globalDailyCap: 999 }));
  assert.throws(() => validateSettingsPatch({ discoveryIntervalSeconds: 10 }));
  assert.throws(() => validateSettingsPatch({ overpassBbox: '20,80,25,85' })); // > 1 deg span
  assert.throws(() => validateSettingsPatch({ osmCategory: 'salon;drop table' }));

  const eff = buildEffectiveConfig(valid);
  const desc = describeSettings(eff, valid);
  assert.equal(desc.discoveryIntervalSeconds, 1200);
  assert.equal(desc.safeguards.whatsappEnabled, false);
  assert.equal(desc.safeguards.dryRunMode, true);

  // Worker applies updated intervals without spawning duplicate instances.
  const db = new DB();
  const wk = new BackgroundWorker(db, { getConfig: () => new Config({}), tickPollMs: 60_000 });
  const idBefore = wk.instanceId;
  wk.applyScheduleIntervals(eff);
  assert.equal(wk.instanceId, idBefore);
  assert.equal(wk.schedules.discovery.intervalSeconds, 1200);
  assert.equal(wk.schedules.delivery.intervalSeconds, 300);
});

test('overview and paginated query builders expose real backend counts and honest unavailable statuses', () => {
  const db = new DB();
  const cfg = new Config({
    WHATSAPP_ENABLED: 'false',
    LIVE_SEND: 'false',
    AUTO_SEND: 'false',
    CAMPAIGN_APPROVED: 'false',
    DAILY_SEND_CAP: '30',
    SEND_INTERVAL_SECONDS: '300',
    GEMINI_API_KEY: '',
  });
  const wk = new BackgroundWorker(db, { getConfig: () => cfg, tickPollMs: 60_000 });

  for (let i = 1; i <= 5; i++) {
    const { id } = db.add({
      company: `Lead Biz ${i}`,
      city: i % 2 === 0 ? 'Patna' : 'Delhi',
      category: 'salon',
      email: `info${i}@biz.example`,
      source_url: `https://www.openstreetmap.org/node/${3000 + i}`,
      signal: 'website_unlisted',
      evidence: 'OSM listing',
    });
    const lead = db.getLead(id!)!;
    lead.score = i <= 2 ? 82 : 65;
    lead.stage = 'qualified';
    if (i === 1) db.consent(lead.id, 'email', 'Verified opt-in 2026-12-19 scope: email demo');
    if (i === 5) db.stop(lead.id, 'Opt-out requested');
  }
  // Trigger duplicate email audit on Lead 1.
  db.add({ company: 'Dup Salon', city: 'Patna', email: 'info1@biz.example', source_url: 'https://example.org' });

  db.insertMessage({
    lead_id: 1,
    channel: 'email',
    kind: 'intro',
    subject: 'Website enquiry',
    body: 'Hello',
    status: 'draft',
    approved: 0,
    mode: 'template',
  });
  db.insertReply(1, 'email', 'ext-1', 'Interested in details', 'interested');

  const ov = buildOverview(db, cfg, wk);
  assert.equal(ov.counts.discoveredLeads, 5);
  assert.equal(ov.counts.highQualityLeads, 2);
  assert.equal(ov.counts.authorizedContacts, 1);
  assert.equal(ov.counts.optedOut, 1);
  assert.equal(ov.counts.repliesReceived, 1);
  assert.equal(ov.integrations.whatsappEnabled, false);
  assert.equal(ov.integrations.imapAvailable, false);
  assert.equal(ov.integrations.aiCredentialsConfigured, false);
  assert.equal(ov.integrations.dryRunMode, true);
  assert.equal(ov.quota.globalDailyCap, 30);

  // Pagination & filtering
  const page1 = queryLeads(db, cfg, { page: 1, pageSize: 2 });
  assert.equal(page1.total, 5);
  assert.equal(page1.totalPages, 3);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.items[0]!.duplicateFlag, true);
  assert.equal(page1.items[0]!.consentStatus, 'authorized');
  assert.equal(page1.items[0]!.recommendedService, 'Website & Booking Setup');

  const search = queryLeads(db, cfg, { q: 'patna', consent: 'suppressed' });
  assert.equal(search.total, 0);

  const authOnly = queryLeads(db, cfg, { consent: 'authorized' });
  assert.equal(authOnly.total, 1);

  assert.equal(queryMessages(db, { status: 'draft' }).total, 1);
  const conv = queryConversations(db, {});
  assert.equal(conv.total, 1);
  assert.equal(conv.imapAvailable, false);
  assert.ok(queryLogs(db, wk, {}).total >= 1);
});

test('dashboard HTML contains required branding, navigation, worker controls, polling, confirmation, and safe auth handling', () => {
  const html = renderDashboardHtml();
  assert.ok(html.includes('MSG Saathi — Sales Intelligence'));
  for (const nav of [
    'Overview',
    'Leads',
    'Message Queue',
    'Conversations',
    'Sender Accounts',
    'AI Usage',
    'Activity Logs',
    'Settings',
  ]) {
    assert.ok(html.includes(nav), `Missing nav label: ${nav}`);
  }
  assert.ok(html.includes('id="wk-start"'));
  assert.ok(html.includes('id="wk-pause"'));
  assert.ok(html.includes('id="wk-resume"'));
  assert.ok(html.includes('id="wk-stop"'));
  assert.ok(html.includes('visibilitychange'));
  assert.ok(html.includes('5000'));
  assert.ok(html.includes('ENABLE LIVE SEND'));
  // Auth token stays in JS memory only (never localStorage/sessionStorage).
  assert.ok(!html.includes('localStorage'));
  assert.ok(!html.includes('sessionStorage'));
  // No heavy charting libraries.
  assert.ok(!html.includes('chart.js'));
  assert.ok(!html.includes('recharts'));
  assert.ok(!html.includes('echarts'));
});
