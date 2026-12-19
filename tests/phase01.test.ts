import assert from 'node:assert/strict';
import test from 'node:test';
import { Config } from '../src/config.js';
import { DB } from '../src/db.js';
import { LlmHttpError, type LlmTransport, Model, sanitizeErrorMessage } from '../src/llm.js';
import { buildTemplate, dispatchMessages, draftForLead, isGenericDraft, regenerateDraft } from '../src/messaging.js';
import { runCycle } from '../src/pipeline.js';
import { assess } from '../src/qualification.js';
import { recordReply } from '../src/replies.js';
import { computeMetrics, exportCsv } from '../src/report.js';

function makeLead(db: DB, idx: number, overrides: Partial<Record<string, string>> = {}) {
  const { id } = db.add({
    company: `Salon Studio ${idx}`,
    city: 'Patna',
    category: 'salon',
    website: '',
    source_url: `https://www.openstreetmap.org/node/${1000 + idx}`,
    signal: 'website_unlisted',
    evidence: 'No website is listed in this source; actual website status is unknown.',
    email: `owner${idx}@example.org`,
    phone: `+9198000000${String(idx).padStart(2, '0')}`,
    ...overrides,
  });
  assert.ok(id);
  return db.getLead(id)!;
}

test('qualifies ICP lead deterministically and respects suppression & CSV formula safety', () => {
  const db = new DB();
  const c = new Config({ ALLOW_CLOUD_AI: 'false', WHATSAPP_ENABLED: 'false' });
  const lead = makeLead(db, 1, { company: '=HYPERLINK("bad")' });
  const result = assess(lead);
  assert.equal(result.fit, true);
  assert.ok(result.score >= 60);

  db.consent(lead.id, 'email', 'Opt-in form submitted 2026-12-18 scope: email demo');
  const reply = recordReply(db, c, lead.id, 'email', 'Please stop emailing me', 'ref-1');
  assert.equal(reply.intent, 'opt_out');
  assert.equal(db.getLead(lead.id)?.suppression, 1);
  assert.equal(computeMetrics(db, c).opted_out, 1);

  const csv = exportCsv(db);
  assert.ok(csv.includes("'=HYPERLINK"));
});

test('separates research and draft budgets so research cannot starve drafting', async () => {
  const db = new DB();
  const c = new Config({
    ALLOW_CLOUD_AI: 'true',
    AI_RESEARCH: 'true',
    DRAFT_MODE: 'ai_review',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-secret-key',
    GEMINI_MODEL: 'gemini-helium',
    LLM_RESEARCH_LIMIT: '2',
    LLM_DRAFT_LIMIT: '3',
    GROQ_FALLBACK_ENABLED: 'false',
    WHATSAPP_ENABLED: 'false',
  });

  for (let i = 1; i <= 5; i++) makeLead(db, i);

  let geminiCalls = 0;
  const transport: LlmTransport = {
    async callGemini({ systemInstruction }) {
      geminiCalls += 1;
      return systemInstruction.includes('sales research')
        ? 'OBSERVED: unlisted\nHYPOTHESIS: check site\nNEXT QUESTION: need web?'
        : `Hello from MSG Saathi for prospect #${geminiCalls}. Would you like details?`;
    },
    async callGroq() {
      throw new Error('Groq should not be called');
    },
  };

  const out = await runCycle(db, c, { transport });
  assert.equal(out.llm.researchCalls, 2);
  assert.equal(out.llm.draftCalls, 3);
  assert.equal(db.insights.size, 2);
  assert.equal(db.messages.filter((m) => m.mode === 'manual').length, 3);
  assert.equal(db.messages.filter((m) => m.mode === 'template').length, 2);
});

test('Gemini is primary; Groq optional fallback does not retry 403/CF 1010 and trips circuit breaker', async () => {
  const db = new DB();
  const c = new Config({
    ALLOW_CLOUD_AI: 'true',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'AIzaSyFakeGeminiKey1234567890',
    GROQ_FALLBACK_ENABLED: 'true',
    GROQ_API_KEY: 'gsk_FakeGroqSecretKey1234567890',
    GROQ_MODEL: 'llama-test',
    LLM_RESEARCH_LIMIT: '5',
    LLM_DRAFT_LIMIT: '5',
    LLM_MAX_RETRIES: '2',
    GROQ_CIRCUIT_COOLDOWN_SECONDS: '3600',
  });

  const lead1 = makeLead(db, 1);
  const lead2 = makeLead(db, 2);

  let geminiAttempts = 0;
  let groqAttempts = 0;
  const transport: LlmTransport = {
    async callGemini() {
      geminiAttempts += 1;
      throw new LlmHttpError('HTTP 503 temporary overload Bearer AIzaSyFakeGeminiKey1234567890', 503);
    },
    async callGroq() {
      groqAttempts += 1;
      throw new LlmHttpError('HTTP 403 Forbidden Cloudflare error code 1010 gsk_FakeGroqSecretKey1234567890', 403, '1010');
    },
  };

  const model = new Model(c, { db, transport, sleepFn: async () => {} });
  const r1 = await model.research(lead1);
  assert.equal(r1, null);
  assert.equal(groqAttempts, 1, 'persistent 403 / CF 1010 must NOT retry');
  assert.equal(model.getStats().groqCircuitOpen, true);

  const r2 = await model.research(lead2);
  assert.equal(r2, null);
  assert.equal(groqAttempts, 1, 'open Groq circuit must skip further Groq calls');
  assert.ok(geminiAttempts >= 2);

  // Verify sanitized error logging with HTTP status & Cloudflare code, zero secret leakage.
  const groqErr = db.events.find((e) => e.kind === 'llm_error' && e.detail.includes('provider=groq'));
  assert.ok(groqErr);
  assert.ok(groqErr.detail.includes('status=403'));
  assert.ok(groqErr.detail.includes('cf=1010'));
  assert.ok(groqErr.detail.includes('retryable=no'));
  assert.ok(groqErr.detail.includes('circuit=open'));
  assert.ok(!groqErr.detail.includes('gsk_FakeGroqSecretKey1234567890'));
  assert.ok(!groqErr.detail.includes('AIzaSyFakeGeminiKey1234567890'));

  const sanitized = sanitizeErrorMessage('Error with Bearer secret123 and ?key=AIza123456789012345678', ['secret123']);
  assert.ok(!sanitized.includes('secret123'));
  assert.ok(!sanitized.includes('AIza123456789012345678'));
});

test('caches successful AI results without repeated calls or budget burn, and never caches failures', async () => {
  const db = new DB();
  const c = new Config({
    ALLOW_CLOUD_AI: 'true',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-key',
    LLM_RESEARCH_LIMIT: '2',
    LLM_DRAFT_LIMIT: '1',
    LLM_MAX_RETRIES: '0',
  });
  const lead = makeLead(db, 1);

  let shouldFail = true;
  let calls = 0;
  const transport: LlmTransport = {
    async callGemini() {
      calls += 1;
      if (shouldFail) throw new LlmHttpError('HTTP 500 boom', 500);
      return 'OBSERVED: source listed\nHYPOTHESIS: verify online presence\nNEXT QUESTION: interested?';
    },
    async callGroq() {
      throw new Error('unexpected');
    },
  };

  const model = new Model(c, { db, transport, sleepFn: async () => {} });
  const failRes = await model.research(lead);
  assert.equal(failRes, null);
  assert.equal(db.aiCache.size, 0, 'failed calls must not be cached');

  shouldFail = false;
  const ok1 = await model.research(lead);
  assert.ok(ok1 && !ok1.cached);
  assert.equal(calls, 2);
  assert.equal(db.aiCache.size, 1);

  // Third call hits cache even though researchCalls === researchLimit (2).
  const ok2 = await model.research(lead);
  assert.ok(ok2 && ok2.cached);
  assert.equal(calls, 2, 'cached response must not repeat API call');
  assert.equal(model.researchCalls, 2);
  assert.equal(model.cacheHits, 1);
});

test('safely regenerates only unsent, unapproved generic intro drafts and preserves history', async () => {
  const db = new DB();
  const c = new Config({
    ALLOW_CLOUD_AI: 'true',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-key',
    DRAFT_MODE: 'template',
    LLM_DRAFT_LIMIT: '5',
    WHATSAPP_ENABLED: 'false',
  });

  const l1 = makeLead(db, 1);
  const l2 = makeLead(db, 2);
  const l3 = makeLead(db, 3);
  db.consent(l2.id, 'email', 'Opt-in recorded 2026-12-18 scope: email updates');
  db.consent(l3.id, 'email', 'Opt-in recorded 2026-12-18 scope: email updates');

  await draftForLead(db, c, l1);
  await draftForLead(db, c, l2);
  await draftForLead(db, c, l3);

  const m1 = db.messages.find((m) => m.lead_id === l1.id)!;
  const m2 = db.messages.find((m) => m.lead_id === l2.id)!;
  const m3 = db.messages.find((m) => m.lead_id === l3.id)!;

  assert.equal(isGenericDraft(m1), true);
  const originalBody = m1.body;

  // Mark m2 approved and m3 sent — neither may be regenerated.
  m2.approved = 1;
  m2.status = 'approved';
  m3.status = 'sent';
  m3.sent_at = new Date().toISOString();

  // Failure leaves existing generic draft untouched.
  const failingModel = new Model(c, {
    db,
    transport: {
      async callGemini() {
        throw new LlmHttpError('HTTP 502 bad gateway', 502);
      },
      async callGroq() {
        throw new Error('unused');
      },
    },
    sleepFn: async () => {},
  });
  const failOut = await regenerateDraft(db, c, failingModel, m1.id);
  assert.equal(failOut.regenerated, false);
  assert.equal(m1.body, originalBody);
  assert.equal(db.messageHistory.length, 0);

  // Success regenerates m1 safely, preserves old body in messageHistory, keeps unapproved.
  const okModel = new Model(c, {
    db,
    transport: {
      async callGemini() {
        return 'Hello from MSG Saathi, tailored draft for Salon Studio 1. Interested?';
      },
      async callGroq() {
        throw new Error('unused');
      },
    },
  });
  const okOut = await regenerateDraft(db, c, okModel, m1.id);
  assert.equal(okOut.regenerated, true);
  assert.equal(m1.status, 'draft');
  assert.equal(m1.approved, 0);
  assert.equal(m1.mode, 'manual');
  assert.equal(m1.revision, 2);
  assert.ok(m1.body.includes('tailored draft for Salon Studio 1'));
  assert.equal(db.messageHistory.length, 1);
  assert.equal(db.messageHistory[0].body, originalBody);

  // Approved & sent drafts are strictly protected.
  assert.equal((await regenerateDraft(db, c, okModel, m2.id)).regenerated, false);
  assert.equal((await regenerateDraft(db, c, okModel, m3.id)).regenerated, false);
  assert.equal(m2.body, buildTemplate(c, 'intro'));
  assert.equal(m3.body, buildTemplate(c, 'intro'));

  // Consent & leads remain preserved.
  assert.ok(db.getLead(l2.id)?.consent_email);
  assert.equal(db.leads.length, 3);
});

test('keeps WhatsApp disabled (email-only) and preserves sending safeguards', async () => {
  const db = new DB();
  const c = new Config({
    WHATSAPP_ENABLED: 'false',
    LIVE_SEND: 'true',
    CAMPAIGN_APPROVED: 'true',
    AUTO_SEND: 'true',
  });

  // Lead with ONLY WhatsApp phone & consent.
  const waOnly = makeLead(db, 10, { email: '', phone: '+919876543210' });
  db.consent(waOnly.id, 'whatsapp', 'Verified WhatsApp opt-in 2026-12-18 scope: updates');
  await draftForLead(db, c, waOnly);
  const msg = db.messages.find((m) => m.lead_id === waOnly.id)!;
  assert.equal(msg.channel, 'manual', 'WhatsApp must stay disabled in email-only Phase 01');

  // Even a pre-existing approved WhatsApp message must be skipped during dispatch.
  db.insertMessage({
    lead_id: waOnly.id,
    channel: 'whatsapp',
    kind: 'intro',
    subject: 'Test',
    body: 'Template',
    status: 'approved',
    approved: 1,
    mode: 'template',
  });
  const sent = await dispatchMessages(db, c, true);
  assert.equal(sent, 0);
  assert.ok(db.events.some((e) => e.kind === 'whatsapp_disabled'));

  // Dry run (live=false) never sends even for consented email leads.
  const emailLead = makeLead(db, 11);
  db.consent(emailLead.id, 'email', 'Verified email opt-in 2026-12-18 scope: demo');
  await draftForLead(db, c, emailLead);
  assert.equal(await dispatchMessages(db, c, false), 0);
});
