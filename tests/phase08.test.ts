/**
 * Phase 08 regression tests — Intelligent Sales & Unified Channel Routing.
 * All tests run offline with all live sending and WhatsApp flags disabled by default.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Config } from '../src/config.js';
import { renderControlDashboardHtml } from '../src/dashboard.js';
import { buildOverview, queryConversations, queryLeads } from '../src/dashboardData.js';
import { DB } from '../src/db.js';
import { dispatchMessages, draftForLead, scheduleFollowups, selectInitialChannel } from '../src/messaging.js';
import { qualifyLeads } from '../src/pipeline.js';
import { assess, recommendServiceInfo } from '../src/qualification.js';
import { classifyReply, recordReply } from '../src/replies.js';
import { DEFAULT_WA_MIN_LEAD_SCORE } from '../src/whatsapp.js';
import { BackgroundWorker } from '../src/worker.js';

function addLead(
  db: DB,
  overrides: Partial<{
    company: string;
    city: string;
    category: string;
    website: string;
    source_url: string;
    signal: string;
    evidence: string;
    email: string;
    phone: string;
  }> = {},
) {
  const { id } = db.add({
    company: overrides.company ?? 'Horizon Clinic',
    city: overrides.city ?? 'Patna',
    category: overrides.category ?? 'clinic',
    website: overrides.website ?? '',
    source_url: overrides.source_url ?? 'https://example.test/listing/1',
    signal: overrides.signal ?? 'website_issue_verified',
    evidence: overrides.evidence ?? 'Verified broken mobile layout on listing',
    email: overrides.email ?? 'owner@horizon.example',
    phone: overrides.phone ?? '+919876543210',
  });
  assert.ok(id);
  return db.getLead(id)!;
}

test('deterministic 0-100 scoring rubric (30/25/20/15/10), honest intent, and 4 service pillars', () => {
  const db = new DB();

  // 1. Lead with no evidence gets 0 businessNeed and 0 purchaseIntent (never invented)
  const bare = addLead(db, {
    company: 'Bare Shop',
    signal: 'requested_quote',
    evidence: '',
    source_url: '',
    email: '',
    phone: '',
  });
  const bareRes = assess(bare);
  assert.equal(bareRes.breakdown.businessNeed, 0);
  assert.equal(bareRes.breakdown.purchaseIntent, 0);
  assert.equal(bareRes.fit, false);

  // 2. Full verified inquiry + opt-in hits 100 max (30 + 25 + 20 + 15 + 10)
  const hot = addLead(db, {
    company: 'Hot Agency',
    category: 'digital agency',
    signal: 'requested_quote',
    evidence: 'Contact form submission asking for development quote',
    email: 'lead@hotagency.example',
    phone: '+919876543201',
  });
  db.consent(hot.id, 'email', 'Explicit opt-in from quote request form');
  const hotRes = assess(hot);
  assert.equal(hotRes.breakdown.serviceMatch, 30);
  assert.equal(hotRes.breakdown.businessNeed, 25);
  assert.equal(hotRes.breakdown.purchaseIntent, 20);
  assert.equal(hotRes.breakdown.businessRelevance, 15);
  assert.equal(hotRes.breakdown.contactQuality, 10);
  assert.equal(hotRes.score, 100);
  assert.equal(hotRes.fit, true);
  assert.ok(hotRes.breakdown.reasons.length >= 5);
  assert.ok(hotRes.breakdown.evidence.length >= 1);

  // 3. All 4 MSG Saathi service categories are recommended accurately
  assert.equal(recommendServiceInfo(hot).category, 'white_label_development');
  const shop = addLead(db, { company: 'Cart Retail', category: 'ecommerce', email: 'a@cart.example' });
  assert.equal(recommendServiceInfo(shop).category, 'applications');
  const clinic = addLead(db, { company: 'Smile Clinic', category: 'clinic', website: '', signal: 'website_unlisted', email: 'b@smile.example' });
  assert.equal(recommendServiceInfo(clinic).category, 'websites');
  const auto = addLead(db, { company: 'Growth Co', category: 'coaching', website: 'https://growth.example', signal: 'website_listed', email: 'c@growth.example' });
  assert.equal(recommendServiceInfo(auto).category, 'automation');

  // qualifyLeads persists breakdown & recommended service
  qualifyLeads(db);
  assert.equal(hot.recommended_service, 'White-Label Development');
  assert.equal(hot.score_breakdown?.purchaseIntent, 20);
});

test('unified channel routing: email primary, WhatsApp score >= 80 opted-in only, channel lock, and cross-business dedup', async () => {
  assert.equal(DEFAULT_WA_MIN_LEAD_SCORE, 80);
  const db = new DB();
  const cfg = new Config({ WHATSAPP_ENABLED: 'true', LIVE_SEND: 'false', CAMPAIGN_APPROVED: 'false', AUTO_SEND: 'false' });

  // Both authorized email & WA -> Email MUST be primary
  const both = addLead(db, { company: 'Dual Auth', email: 'dual@example.test', phone: '+919800001001' });
  both.score = 92;
  db.consent(both.id, 'email', 'Explicit email opt-in on web form');
  db.consent(both.id, 'whatsapp', 'Explicit WhatsApp opt-in on web form');
  assert.equal(selectInitialChannel(db, cfg, both), 'email');

  // WA-only lead scoring 79 -> MUST NOT select WhatsApp
  const waLow = addLead(db, { company: 'Score 79 Biz', email: '', phone: '+919800001002' });
  waLow.score = 79;
  db.consent(waLow.id, 'whatsapp', 'Explicit WhatsApp opt-in on web form');
  assert.equal(selectInitialChannel(db, cfg, waLow), 'manual');

  // WA-only lead scoring 80 -> eligible for WhatsApp when enabled
  const waHigh = addLead(db, { company: 'Score 80 Biz', email: '', phone: '+919800001003' });
  waHigh.score = 80;
  db.consent(waHigh.id, 'whatsapp', 'Explicit WhatsApp opt-in on web form');
  assert.equal(selectInitialChannel(db, cfg, waHigh), 'whatsapp');

  // First draft locks channel; second intro draft on another channel is blocked
  const firstDrafted = await draftForLead(db, cfg, both);
  assert.equal(firstDrafted, true);
  assert.equal(db.routes.get(`${both.id}:initial_channel`), 'email');
  const secondDrafted = await draftForLead(db, cfg, both);
  assert.equal(secondDrafted, false);

  // Even if email consent is later cleared, locked channel remains email
  both.consent_email = '';
  assert.equal(selectInitialChannel(db, cfg, both), 'email');

  // Cross-business dedup blocks sending intro to duplicate company+city record with different email
  const dupDb = new DB();
  const liveCfg = new Config({ WHATSAPP_ENABLED: 'false', LIVE_SEND: 'true', CAMPAIGN_APPROVED: 'true', AUTO_SEND: 'true' });
  const orig = addLead(dupDb, { company: 'Same Biz', city: 'Patna', email: 'one@samebiz.example', phone: '' });
  const dup = addLead(dupDb, { company: 'Same Biz', city: 'Patna', email: 'two@samebiz.example', phone: '' });
  dupDb.consent(orig.id, 'email', 'Explicit email opt-in recorded');
  dupDb.consent(dup.id, 'email', 'Explicit email opt-in recorded');
  // Force a second distinct lead row simulating duplicate imported company+city
  dupDb.leads.push({
    ...orig,
    id: 999,
    fingerprint: 'different-fp',
    email: 'alt@samebiz.example',
    phone: '',
    consent_email: '2026-12-19 | opt-in',
  });
  dupDb.insertMessage({ lead_id: orig.id, channel: 'email', kind: 'intro', subject: 'Hi', body: 'Sent intro', status: 'sent', approved: 1, mode: 'template' });
  dupDb.insertMessage({ lead_id: 999, channel: 'email', kind: 'intro', subject: 'Hi', body: 'Dup intro', status: 'approved', approved: 1, mode: 'template' });
  let smtpCalls = 0;
  const sent = await dispatchMessages(dupDb, liveCfg, true, {
    transport: {
      async verify() { return { ok: true }; },
      async send() { smtpCalls += 1; return { outcome: 'accepted', remoteId: 'r1' }; },
    },
  });
  assert.equal(sent, 0);
  assert.equal(smtpCalls, 0);
});

test('conversation intelligence: 6 intents, safe drafts, escalation, cross-channel suppression, and max 1 follow-up >= 48h', () => {
  assert.equal(classifyReply('Please stop contacting me'), 'opt_out');
  assert.equal(classifyReply('Not interested right now, no thanks'), 'not_interested');
  assert.equal(classifyReply('What is your pricing and discount?'), 'pricing_request');
  assert.equal(classifyReply('Can we schedule a meeting tomorrow?'), 'meeting_request');
  assert.equal(classifyReply('Yes, interested! Send details'), 'interested');
  assert.equal(classifyReply('Okay let me check internally'), 'uncertain');

  const db = new DB();
  const cfg = new Config({ WHATSAPP_ENABLED: 'false', LIVE_SEND: 'false', CAMPAIGN_APPROVED: 'false', AUTO_SEND: 'false' });

  // Pricing request escalates & creates UNAPPROVED draft with NO promised discount or deadline
  const pLead = addLead(db, { company: 'Price Corp', email: 'buyer@price.example', phone: '+919800002001' });
  db.consent(pLead.id, 'email', 'Explicit email opt-in recorded');
  db.insertMessage({ lead_id: pLead.id, channel: 'email', kind: 'followup', subject: 'FU', body: 'FU', status: 'draft', approved: 0, mode: 'template' });
  const pr = recordReply(db, cfg, pLead.id, 'email', 'Can you send pricing and give a 30% discount?', 'r-price-1');
  assert.equal(pr.intent, 'pricing_request');
  assert.equal(pr.needsOperator, true);
  assert.equal(db.messages[0].status, 'cancelled', 'Follow-up must stop when reply arrives');
  const draft = db.messages.find((m) => m.lead_id === pLead.id && m.kind === 'response');
  assert.ok(draft);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.approved, 0);
  assert.ok(!/discount|%\s*off|by friday|guaranteed/i.test(draft.body), 'Draft must never promise discounts or dates');

  // Opt-out immediately suppresses across BOTH email and phone
  const sLead = addLead(db, { company: 'Stop Corp', email: 'stop@stop.example', phone: '+919800002002' });
  const sr = recordReply(db, cfg, sLead.id, 'whatsapp', 'STOP messaging us', 'r-stop-1');
  assert.equal(sr.intent, 'opt_out');
  assert.equal(sLead.suppression, 1);
  assert.ok(db.suppression.has('stop@stop.example'));
  assert.ok(db.suppression.has('+919800002002'));

  // Follow-up policy: min 48h and max 1 follow-up per lead
  const fLead = addLead(db, { company: 'Follow Corp', email: 'fu@follow.example', phone: '' });
  fLead.stage = 'contacted';
  db.consent(fLead.id, 'email', 'Explicit email opt-in recorded');
  const t0 = Date.parse('2026-12-15T00:00:00Z');
  db.insertMessage({ lead_id: fLead.id, channel: 'email', kind: 'intro', subject: 'Hi', body: 'Intro', status: 'sent', approved: 1, mode: 'template' });
  db.messages[db.messages.length - 1].sent_at = new Date(t0).toISOString().replace(/\.\d{3}Z$/, '+00:00');

  // At 24h -> 0 follow-ups
  assert.equal(scheduleFollowups(db, cfg, t0 + 24 * 3600 * 1000), 0);
  // At 49h -> exactly 1 follow-up
  assert.equal(scheduleFollowups(db, cfg, t0 + 49 * 3600 * 1000), 1);
  // Calling again at 120h -> 0 additional follow-ups (max 1)
  assert.equal(scheduleFollowups(db, cfg, t0 + 120 * 3600 * 1000), 0);
});

test('dashboard data and HTML expose Phase 08 filters, escalation status, real metrics, and inbox notice', () => {
  const db = new DB();
  const cfg = new Config({ WHATSAPP_ENABLED: 'false', LIVE_SEND: 'false', CAMPAIGN_APPROVED: 'false', AUTO_SEND: 'false' });
  const worker = new BackgroundWorker(db, { getConfig: () => cfg });

  const l1 = addLead(db, { company: 'Top Lead', email: 'top@lead.example', signal: 'requested_quote', evidence: 'Form quote request' });
  db.consent(l1.id, 'email', 'Explicit opt-in from quote form');
  const l2 = addLead(db, { company: 'Low Lead', email: 'low@lead.example', signal: 'website_unlisted', evidence: 'Unlisted only' });
  qualifyLeads(db);
  db.insertMessage({ lead_id: l1.id, channel: 'email', kind: 'intro', subject: 'Hi', body: 'Intro', status: 'sent', approved: 1, mode: 'template' });
  recordReply(db, cfg, l1.id, 'email', 'Interested, please send details', 'r-int-1');

  const highPri = queryLeads(db, cfg, { stage: 'high_priority' });
  assert.equal(highPri.total, 1);
  assert.equal(highPri.items[0].company, 'Top Lead');
  assert.ok(highPri.items[0].scoreBreakdown.purchaseIntent === 20);
  assert.equal(highPri.items[0].channelLocked, true);

  const interested = queryLeads(db, cfg, { stage: 'interested' });
  assert.equal(interested.total, 1);
  assert.equal(l2.score < 80, true);

  const conv = queryConversations(db, {});
  assert.equal(conv.items[0].status, 'draft_pending');
  assert.ok(conv.items[0].pending_draft_id !== null);

  const ov = buildOverview(db, cfg, worker);
  assert.equal(ov.conversionMetrics.contacted, 1);
  assert.equal(ov.conversionMetrics.replied, 1);
  assert.equal(ov.conversionMetrics.replyRatePct, 100);
  assert.equal(ov.counts.pendingOperatorActions, 1);

  const html = renderControlDashboardHtml();
  assert.ok(html.includes('High priority (80+)'));
  assert.ok(html.includes('Interested clients'));
  assert.ok(html.includes('Email reply automation is unavailable until a supported inbox integration is configured'));
  assert.ok(html.includes('Pending operator actions'));
});
