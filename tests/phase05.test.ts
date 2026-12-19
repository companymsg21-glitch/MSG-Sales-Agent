import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Config } from '../src/config.js';
import { DB } from '../src/db.js';
import {
  DEFAULT_DRAFT_MAX_TOKENS,
  DEFAULT_RESEARCH_MAX_TOKENS,
  LlmHttpError,
  type LlmTransport,
  Model,
  sanitizeErrorMessage,
} from '../src/llm.js';
import { autoApproveTemplates, dispatchMessages, draftForLead } from '../src/messaging.js';
import { runCycle } from '../src/pipeline.js';
import type { SmtpTransport } from '../src/router.js';
import { BackgroundWorker } from '../src/worker.js';

function makeLead(db: DB, idx: number, category = 'salon') {
  const { id } = db.add({
    company: `Opti Biz ${idx}`,
    city: 'Patna',
    category,
    website: '',
    source_url: `https://www.openstreetmap.org/node/${2000 + idx}`,
    signal: 'website_unlisted',
    evidence: 'OSM listing has no website field.',
    email: `contact${idx}@opti.example`,
    phone: `+9198000003${String(idx).padStart(2, '0')}`,
  });
  assert.ok(id);
  return db.getLead(id)!;
}

test('uses compact prompts, structured JSON schemas, 400/300 max output tokens, and tracks token usage/costs separately', async () => {
  const db = new DB();
  const cfg = new Config({
    ALLOW_CLOUD_AI: 'true',
    AI_RESEARCH: 'true',
    DRAFT_MODE: 'ai_review',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL: 'gemini-2.5-flash',
    GEMINI_INPUT_COST_PER_1M: '0.15',
    GEMINI_OUTPUT_COST_PER_1M: '0.60',
    GROQ_FALLBACK_ENABLED: 'false',
    WHATSAPP_ENABLED: 'false',
  });

  const lead = makeLead(db, 1);
  lead.stage = 'qualified';

  const seen: Array<{ maxOutputTokens?: number; hasSchema: boolean; promptLen: number; prompt: string }> = [];
  const transport: LlmTransport = {
    async callGemini(params) {
      seen.push({
        maxOutputTokens: params.maxOutputTokens,
        hasSchema: Boolean(params.responseSchema),
        promptLen: params.prompt.length,
        prompt: params.prompt,
      });
      if (params.systemInstruction.includes('sales research')) {
        return {
          text: JSON.stringify({
            observed: 'Listed as salon in Patna; website field empty.',
            hypothesis: 'May be open to discussing a website (unverified).',
            next_question: 'Do you currently use a website for bookings?',
          }),
          usage: { inputTokens: 100, outputTokens: 80, totalTokens: 180 },
        };
      }
      return {
        text: JSON.stringify({
          subject: 'Website enquiry for Opti Biz 1',
          body: 'Hello from MSG Saathi. We noticed Opti Biz 1 is listed in Patna. Would you like details on a website? Reply STOP to opt out.',
        }),
        usage: { inputTokens: 120, outputTokens: 60, totalTokens: 180 },
      };
    },
    async callGroq() {
      throw new Error('Groq must remain disabled by default');
    },
  };

  const model = new Model(cfg, { db, transport });
  assert.equal(model.researchMaxTokens, DEFAULT_RESEARCH_MAX_TOKENS);
  assert.equal(model.researchMaxTokens, 400);
  assert.equal(model.draftMaxTokens, DEFAULT_DRAFT_MAX_TOKENS);
  assert.equal(model.draftMaxTokens, 300);

  const res = await model.research(lead);
  assert.ok(res?.content.includes('OBSERVED:'));
  assert.equal(res?.usage?.totalTokens, 180);

  const draft = await model.draft(lead);
  assert.equal(draft?.subject, 'Website enquiry for Opti Biz 1');
  assert.ok(draft?.content.includes('MSG Saathi'));

  // Never send PII (email/phone) in prompts; enforce compact prompts + schemas + token caps.
  assert.equal(seen.length, 2);
  assert.equal(seen[0]!.maxOutputTokens, 400);
  assert.equal(seen[1]!.maxOutputTokens, 300);
  assert.equal(seen[0]!.hasSchema, true);
  assert.equal(seen[1]!.hasSchema, true);
  for (const s of seen) {
    assert.ok(s.promptLen < 320, `prompt should stay compact (got ${s.promptLen})`);
    assert.ok(!s.prompt.includes(lead.email), 'PII email must not be sent to AI');
    assert.ok(!s.prompt.includes(lead.phone), 'PII phone must not be sent to AI');
  }

  // Verify separate per-task metrics and exact estimated costs.
  const stats = model.getStats();
  assert.equal(stats.groqFallbackEnabled, false);
  assert.equal(stats.tasks.research.calls, 1);
  assert.equal(stats.tasks.research.inputTokens, 100);
  assert.equal(stats.tasks.research.outputTokens, 80);
  assert.equal(stats.tasks.research.estimatedCostUsd, (100 * 0.15 + 80 * 0.6) / 1_000_000);
  assert.equal(stats.tasks.draft.calls, 1);
  assert.equal(stats.tasks.draft.inputTokens, 120);
  assert.equal(stats.tasks.draft.outputTokens, 60);
  assert.equal(stats.tasks.draft.estimatedCostUsd, (120 * 0.15 + 60 * 0.6) / 1_000_000);
});

test('persists AI cache and usage metrics across restarts to avoid repeated calls on unchanged leads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saathi-p05-cache-'));
  const stateFile = path.join(tmpDir, 'state.json');
  try {
    const db = new DB();
    const cfg = new Config({
      ALLOW_CLOUD_AI: 'true',
      AI_RESEARCH: 'true',
      DRAFT_MODE: 'ai_review',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
      WHATSAPP_ENABLED: 'false',
    });
    const lead = makeLead(db, 2);
    lead.stage = 'qualified';
    // Add an unqualified lead; deterministic rules must filter it out before AI.
    const unqualified = makeLead(db, 3, 'unrelated_hardware');
    unqualified.website = 'https://already-listed.example';
    unqualified.signal = 'none';

    let calls = 0;
    const transport: LlmTransport = {
      async callGemini() {
        calls += 1;
        return {
          text: JSON.stringify({
            observed: 'Salon in Patna.',
            hypothesis: 'Unverified.',
            next_question: 'Open to chatting?',
          }),
          usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 },
        };
      },
      async callGroq() {
        throw new Error('unused');
      },
    };

    const m1 = new Model(cfg, { db, transport });
    await m1.research(lead);
    assert.equal(calls, 1);
    db.saveState(stateFile);

    // Reload into fresh DB and call again on unchanged lead -> cache hit, zero API calls.
    const restored = new DB();
    assert.equal(restored.loadState(stateFile), true);
    const m2 = new Model(cfg, { db: restored, transport });
    const cached = await m2.research(lead);
    assert.equal(cached?.cached, true);
    assert.equal(calls, 1, 'restored cache must prevent repeated AI call');
    assert.equal(restored.llmMetrics.research.calls, 1);
    assert.equal(restored.llmMetrics.research.cacheHits, 1);
    assert.equal(restored.llmMetrics.research.totalTokens, 120);

    // Unqualified lead never triggers AI in runCycle.
    const cycleOut = await runCycle(restored, cfg, { transport });
    assert.equal(cycleOut.llm.researchCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('never auto-approves or auto-sends generic fallback drafts when AI draft mode fails', async () => {
  const db = new DB();
  const cfg = new Config({
    ALLOW_CLOUD_AI: 'true',
    DRAFT_MODE: 'ai_review',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-key',
    CAMPAIGN_APPROVED: 'true',
    AUTO_SEND: 'true',
    LIVE_SEND: 'true',
    WHATSAPP_ENABLED: 'false',
    SEND_INTERVAL_SECONDS: '0',
    GLOBAL_REPLY_TO: 'company.msg21@gmail.com',
    SMTP_PROFILES_JSON: JSON.stringify([
      {
        id: 'sender1',
        prefix: 'S1',
        provider: 'smtp',
        purpose: 'Outreach',
        categories: ['salon'],
        dailyCap: 5,
        verifiedDomain: 'msgsaathi.example',
      },
    ]),
    S1_SMTP_HOST: 'smtp.msgsaathi.example',
    S1_SMTP_PORT: '587',
    S1_SMTP_MODE: 'starttls',
    S1_SMTP_USER: 'u',
    S1_SMTP_PASSWORD: 'p',
    S1_FROM_EMAIL: 'sales@msgsaathi.example',
  });
  const lead = makeLead(db, 5);
  lead.stage = 'qualified';
  db.consent(lead.id, 'email', 'Verified opt-in 2026-12-19 scope: email demo');

  const model = new Model(cfg, {
    db,
    transport: {
      async callGemini() {
        throw new LlmHttpError('HTTP 403 denied', 403);
      },
      async callGroq() {
        throw new Error('disabled');
      },
    },
    sleepFn: async () => {},
  });

  await draftForLead(db, cfg, lead, model);
  const msg = db.messages.find((m) => m.lead_id === lead.id)!;
  assert.equal(msg.source_provider, 'template_fallback');
  assert.equal(msg.status, 'draft');
  assert.equal(msg.approved, 0);
  assert.equal(db.llmMetrics.draft.failures, 1);

  // autoApproveTemplates must leave fallback draft unapproved.
  assert.equal(autoApproveTemplates(db, cfg), 0);
  assert.equal(msg.status, 'draft');

  // Even if forcibly marked approved with AUTO_SEND=true, dispatchMessages blocks fallback drafts.
  msg.status = 'approved';
  msg.approved = 1;
  let sendCount = 0;
  const smtpTransport: SmtpTransport = {
    async verify() {
      return { ok: true };
    },
    async send() {
      sendCount += 1;
      return { outcome: 'accepted' };
    },
  };
  const dispatched = await dispatchMessages(db, cfg, true, { transport: smtpTransport });
  assert.equal(dispatched, 0);
  assert.equal(sendCount, 0);
  assert.ok(db.events.some((e) => e.kind === 'fallback_draft_blocked'));
});

test('pauses AI-dependent worker tasks cleanly when AI credentials are missing without crashing', async () => {
  const clock = Date.parse('2026-12-19T12:00:00Z');
  const db = new DB();
  const cfg = new Config({
    ALLOW_CLOUD_AI: 'true',
    AI_RESEARCH: 'true',
    DRAFT_MODE: 'ai_review',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: '',
    GROQ_FALLBACK_ENABLED: 'false',
    WHATSAPP_ENABLED: 'false',
  });
  const lead = makeLead(db, 8);
  lead.stage = 'qualified';

  const worker = new BackgroundWorker(db, {
    getConfig: () => cfg,
    nowFn: () => clock,
    tickPollMs: 60_000,
  });
  worker.schedules.discovery.nextRunAt = clock + 600_000;
  worker.schedules.delivery.nextRunAt = clock + 600_000;
  worker.schedules.research.nextRunAt = clock;
  worker.schedules.drafting.nextRunAt = clock;

  worker.start();
  await worker.tick(); // research
  assert.equal(worker.state, 'RUNNING');
  assert.match(worker.schedules.research.lastResult, /paused: missing AI credentials/i);

  await worker.tick(); // drafting
  assert.equal(worker.state, 'RUNNING');
  assert.match(worker.schedules.drafting.lastResult, /paused: missing AI credentials/i);
  assert.equal(db.messages.length, 0, 'no generic fallback draft generated while AI creds missing');
  await worker.stop();
});

test('security cleanup: .env.example has empty secret placeholders, .gitignore covers secrets, and redactor catches AQ/Brevo keys', () => {
  const envExample = fs.readFileSync('.env.example', 'utf-8');
  for (const key of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'COMPATIBLE_API_KEY', 'SMTP_USER', 'SMTP_PASSWORD', 'IMAP_PASSWORD', 'WA_ACCESS_TOKEN']) {
    const m = envExample.match(new RegExp(`^${key}=(.*)$`, 'm'));
    assert.ok(m, `${key} must exist in .env.example`);
    assert.equal(m[1]!.trim(), '', `${key} must have an empty placeholder in .env.example`);
  }
  assert.ok(!/(AQ\.|gsk_|xsmtpsib-|AIza)[0-9A-Za-z\-_.]{12,}/.test(envExample));

  const gitignore = fs.readFileSync('.gitignore', 'utf-8');
  assert.match(gitignore, /^\.env$/m);
  assert.match(gitignore, /data\/state\.json/);
  assert.match(gitignore, /data\/sender_profiles\.json/);
  assert.match(gitignore, /\*\.key/);

  const redacted = sanitizeErrorMessage(
    'err AQ.Ab8FakeGeminiToken1234567890 xsmtpsib-FakeBrevoRelaySecretKey1234567890 password=mysecretpass',
  );
  assert.ok(!redacted.includes('FakeGeminiToken'));
  assert.ok(!redacted.includes('FakeBrevoRelaySecretKey'));
  assert.ok(!redacted.includes('mysecretpass'));
});
