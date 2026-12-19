/**
 * Express server entry point for MSG Saathi Sales Agent (Node.js migration).
 * Replaces CLI main.py while keeping demo and real CRM stores strictly separated.
 */
import crypto from 'node:crypto';
import express from 'express';
import { AdminAuth } from './src/auth.js';
import { Config } from './src/config.js';
import { buildOverview, queryConversations, queryLeads, queryLogs, queryMessages } from './src/dashboardData.js';
import { type Channel, DB, nowIso } from './src/db.js';
import { discoverOverpass, parseCsv } from './src/discovery.js';
import { enrichMissingEmails } from './src/enrichment.js';
import { createEmptyGmailState, loadGmailPublicConfig, syncGmailReplies } from './src/gmail.js';
import { Model } from './src/llm.js';
import { buildComposeUrl, dispatchMessages, eligible, isWhatsAppEnabled, regenerateDraft } from './src/messaging.js';
import { DEMO_LEADS, qualifyLeads, runCycle } from './src/pipeline.js';
import { buildReadinessReport } from './src/readiness.js';
import { recordReply } from './src/replies.js';
import { computeMetrics, exportCsv, renderDashboardHtml } from './src/report.js';
import { DEFAULT_GLOBAL_DAILY_CAP, DEFAULT_SEND_INTERVAL_SECONDS, SmtpRouter } from './src/router.js';
import { buildEffectiveConfig, describeSettings, validateSettingsPatch } from './src/settings.js';
import { DEFAULT_SQLITE_PATH, isSqlitePath, SqliteStore } from './src/sqliteStore.js';
import {
  processWebhookPayload,
  validateWebhookSignature,
  verifyWebhookChallenge,
  WhatsAppRouter,
} from './src/whatsapp.js';
import { BackgroundWorker } from './src/worker.js';

interface RawBodyReq extends express.Request {
  rawBody?: Buffer;
}

const app = express();
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      const r = req as RawBodyReq;
      if (r.originalUrl?.startsWith('/api/webhooks/whatsapp')) {
        r.rawBody = Buffer.from(buf);
      }
    },
  }),
);

const config = new Config();
const realDb = new DB();
const demoDb = new DB();
const stateFile = config.get('STATE_FILE', DEFAULT_SQLITE_PATH);
const gmailState = createEmptyGmailState();
const smtpTestResults = new Map<string, { ok: boolean; error?: string }>();
let sqliteStore: SqliteStore | undefined;

try {
  if (isSqlitePath(stateFile)) {
    sqliteStore = new SqliteStore(stateFile);
    realDb.sqliteStore = sqliteStore;
    const recovered = sqliteStore.recoverInterruptedSends();
    sqliteStore.importJsonIdempotent('data/state.json', realDb);
    sqliteStore.loadIntoDb(realDb);
    if (recovered > 0) {
      realDb.audit('crash_recovery', `Marked ${recovered} interrupted sending message(s) uncertain`);
      sqliteStore.saveFromDb(realDb);
    }
  } else {
    realDb.loadState(stateFile);
  }
} catch (err) {
  console.warn('State initialization warning:', err instanceof Error ? err.message : 'failed to load state');
}

function persistState(): void {
  try {
    realDb.saveState(stateFile);
  } catch (err) {
    console.warn('State persistence warning:', err instanceof Error ? err.message : 'write failed');
  }
}

function effectiveConfig(): Config {
  return buildEffectiveConfig(realDb.settingsOverrides);
}

const adminAuth = new AdminAuth(realDb, () => new Config(), persistState);

const worker = new BackgroundWorker(realDb, {
  getConfig: () => effectiveConfig(),
  stateFile,
});
worker.recoverOnStartup(effectiveConfig().yes('WORKER_AUTO_RESUME'));

function pickDb(mode: unknown): { db: DB; isDemo: boolean } {
  return mode === 'real' ? { db: realDb, isDemo: false } : { db: demoDb, isDemo: true };
}

async function seedDemo(): Promise<ReturnType<typeof runCycle>> {
  for (const row of DEMO_LEADS) {
    demoDb.add(row, true);
  }
  const demoConfig = new Config({
    LLM_PROVIDER: 'rules',
    AUTO_SEND: 'false',
    IMAP_HOST: '',
    ALLOW_CLOUD_AI: 'false',
  });
  return runCycle(demoDb, demoConfig, { demo: true });
}

// Seed the isolated demo CRM on startup so the initial dashboard mirrors demo_report.html.
void seedDemo();

app.get('/', (_req, res) => {
  res.type('html').send(renderDashboardHtml());
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/auth/status', (req, res) => {
  res.json(adminAuth.status(req));
});

app.post('/api/auth/setup', (req, res) => {
  const result = adminAuth.setup(String(req.body?.password ?? ''));
  if (!result.ok) {
    res.status(409).json({ error: result.error });
    return;
  }
  res.json({ ok: true, token: result.token });
});

app.post('/api/auth/login', (req, res) => {
  const result = adminAuth.login(String(req.body?.password ?? ''));
  if (!result.ok) {
    res.status(401).json({ error: result.error });
    return;
  }
  res.json({ ok: true, token: result.token });
});

app.post('/api/auth/logout', (req, res) => {
  adminAuth.logout(req);
  res.json({ ok: true });
});

// Official Meta WhatsApp Cloud API webhooks (verified via challenge token / HMAC-SHA256 signature).
app.get('/api/webhooks/whatsapp', (req, res) => {
  const eff = effectiveConfig();
  const out = verifyWebhookChallenge(req.query as Record<string, unknown>, eff.get('WA_WEBHOOK_VERIFY_TOKEN'));
  if (!out.ok || !out.challenge) {
    res.status(403).json({ error: out.error ?? 'Webhook verification failed' });
    return;
  }
  res.type('text/plain').send(out.challenge);
});

app.post('/api/webhooks/whatsapp', (req, res) => {
  const eff = effectiveConfig();
  const rawBody = (req as RawBodyReq).rawBody;
  const sig = typeof req.headers['x-hub-signature-256'] === 'string' ? req.headers['x-hub-signature-256'] : undefined;
  if (!validateWebhookSignature(rawBody, sig, eff.get('WA_APP_SECRET'))) {
    res.status(401).json({ error: 'Invalid webhook signature' });
    return;
  }
  const processed = processWebhookPayload(realDb, eff, req.body);
  persistState();
  res.json({ ok: true, ...processed });
});

// Protect all administrative APIs below with Bearer authentication.
app.use('/api', adminAuth.middleware);

app.get('/api/overview', (_req, res) => {
  res.json(buildOverview(realDb, effectiveConfig(), worker));
});

app.get('/api/leads', (req, res) => {
  const { db } = pickDb(req.query.mode);
  res.json(
    queryLeads(db, effectiveConfig(), {
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      stage: typeof req.query.stage === 'string' ? req.query.stage : undefined,
      consent: typeof req.query.consent === 'string' ? req.query.consent : undefined,
      suppression: typeof req.query.suppression === 'string' ? req.query.suppression : undefined,
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

app.get('/api/messages', (req, res) => {
  const { db } = pickDb(req.query.mode);
  res.json(
    queryMessages(db, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      channel: typeof req.query.channel === 'string' ? req.query.channel : undefined,
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

app.get('/api/conversations', (req, res) => {
  const { db } = pickDb(req.query.mode);
  res.json(queryConversations(db, { page: req.query.page, pageSize: req.query.pageSize }));
});

app.get('/api/logs', (req, res) => {
  res.json(
    queryLogs(realDb, worker, {
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

app.get('/api/settings', (_req, res) => {
  res.json(describeSettings(effectiveConfig(), realDb.settingsOverrides));
});

app.put('/api/settings', (req, res) => {
  try {
    const patch = validateSettingsPatch(req.body);
    realDb.settingsOverrides = { ...realDb.settingsOverrides, ...patch };
    const eff = effectiveConfig();
    worker.applyScheduleIntervals(eff);
    realDb.audit('settings_updated', Object.keys(patch).join(', ') || 'no changes');
    persistState();
    res.json(describeSettings(eff, realDb.settingsOverrides));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid settings' });
  }
});

app.get('/api/doctor', (_req, res) => {
  const liveCfg = effectiveConfig();
  const rawProvider = liveCfg.get('LLM_PROVIDER', 'gemini').toLowerCase();
  const status: Record<string, string> = {
    runtime: `Node.js ${process.version}`,
    storage: 'in-memory (demo and real separated)',
    LLM_PROVIDER: rawProvider === 'rules' ? 'rules' : 'gemini',
    GEMINI_MODEL: liveCfg.get('GEMINI_MODEL', 'gemini-2.5-flash'),
  };
  for (const key of [
    'LLM_RESEARCH_LIMIT',
    'LLM_DRAFT_LIMIT',
    'LLM_RESEARCH_MAX_TOKENS',
    'LLM_DRAFT_MAX_TOKENS',
    'GROQ_FALLBACK_ENABLED',
    'WHATSAPP_ENABLED',
    'DISCOVERY_PROVIDER',
    'OSM_CATEGORY',
    'OVERPASS_BBOX',
    'ENRICH_EMAILS',
    'DAILY_SEND_CAP',
    'SEND_INTERVAL_SECONDS',
    'GLOBAL_REPLY_TO',
    'LIVE_SEND',
    'CAMPAIGN_APPROVED',
    'AUTO_SEND',
    'MULTI_SENDER',
  ]) {
    const fallback =
      key === 'LLM_RESEARCH_LIMIT'
        ? '5'
        : key === 'LLM_DRAFT_LIMIT'
          ? '15'
          : key === 'LLM_RESEARCH_MAX_TOKENS'
            ? '400'
            : key === 'LLM_DRAFT_MAX_TOKENS'
              ? '300'
              : key === 'DAILY_SEND_CAP'
                ? String(DEFAULT_GLOBAL_DAILY_CAP)
                : key === 'SEND_INTERVAL_SECONDS'
                  ? String(DEFAULT_SEND_INTERVAL_SECONDS)
              : key === 'GLOBAL_REPLY_TO'
                ? liveCfg.get('REPLY_TO')
                : key === 'DISCOVERY_PROVIDER'
                  ? 'csv'
                  : 'false';
    status[key] = liveCfg.get(key, fallback);
  }
  // Ensure Groq fallback stays disabled unless explicitly enabled.
  if (status.GROQ_FALLBACK_ENABLED !== 'true') status.GROQ_FALLBACK_ENABLED = 'false';
  for (const key of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'COMPATIBLE_API_KEY', 'SMTP_PASSWORD', 'IMAP_PASSWORD', 'WA_ACCESS_TOKEN']) {
    status[key] = liveCfg.get(key) ? 'configured' : 'not configured';
  }
  res.json(status);
});

app.get('/api/state', (req, res) => {
  const { db } = pickDb(req.query.mode);
  const metrics = computeMetrics(db, config);
  const leads = [...db.leads]
    .sort((a, b) => a.demo - b.demo || b.score - a.score || a.id - b.id)
    .slice(0, 500)
    .map((l) => ({
      ...l,
      insight: db.insights.get(l.id)?.notes ?? '',
      audit: db.websiteAudits.get(l.id)?.observation ?? '',
    }));
  const messages = [...db.messages]
    .sort((a, b) => b.id - a.id)
    .slice(0, 100)
    .map((m) => {
      const lead = db.getLead(m.lead_id);
      return {
        ...m,
        company: lead?.company ?? '',
        demo: lead?.demo ?? 0,
      };
    });
  res.json({
    timestamp: nowIso(),
    metrics,
    leads,
    messages,
  });
});

app.post('/api/demo', async (_req, res) => {
  try {
    const result = await seedDemo();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Demo error' });
  }
});

app.post('/api/cycle', async (req, res) => {
  try {
    const { db, isDemo } = pickDb(req.body?.mode);
    const live = Boolean(req.body?.live);
    const discover = Boolean(req.body?.discover);
    const enrich = Boolean(req.body?.enrich);
    const regenerateGeneric = Boolean(req.body?.regenerateGeneric);
    const eff = effectiveConfig();
    if (live && !isDemo && !(eff.yes('LIVE_SEND') && eff.yes('AUTO_SEND') && eff.yes('CAMPAIGN_APPROVED'))) {
      res.status(400).json({
        error: 'Set LIVE_SEND, AUTO_SEND and CAMPAIGN_APPROVED only after reviewing configured campaign',
      });
      return;
    }
    const result = await runCycle(db, eff, {
      live: isDemo ? false : live,
      demo: isDemo,
      discover: isDemo ? false : discover,
      enrich: isDemo ? false : enrich,
      regenerateGeneric: isDemo ? false : regenerateGeneric,
    });
    persistState();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Cycle error' });
  }
});

app.post('/api/discover', async (req, res) => {
  try {
    const liveCfg = effectiveConfig();
    const found = await discoverOverpass(realDb, liveCfg, {
      overpassUrl: req.body?.overpassUrl ? String(req.body.overpassUrl) : undefined,
      bbox: req.body?.bbox ? String(req.body.bbox) : undefined,
      category: req.body?.category ? String(req.body.category) : undefined,
      city: req.body?.city ? String(req.body.city) : undefined,
      maxElements: req.body?.maxElements ? Number(req.body.maxElements) : undefined,
    });
    let discovered = 0;
    let duplicates = 0;
    for (const row of found.rows) {
      const out = realDb.add(row, false);
      if (out.isNew) discovered += 1;
      else duplicates += 1;
    }
    const qualified = qualifyLeads(realDb);
    res.json({
      discovered,
      duplicates,
      qualified,
      totalFetched: found.rows.length,
      cached: found.cached,
      categories: found.categories,
      bbox: found.bbox,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Discovery error' });
  }
});

app.post('/api/enrich', async (req, res) => {
  try {
    const liveCfg = new Config();
    const limit = req.body?.limit ? Number(req.body.limit) : undefined;
    const out = await enrichMissingEmails(realDb, liveCfg, { limit });
    const qualified = out.enriched > 0 ? qualifyLeads(realDb) : 0;
    res.json({ ...out, qualified });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Enrichment error' });
  }
});

app.post('/api/import', (req, res) => {
  try {
    const csvText = String(req.body?.csv ?? '');
    const withConsent = Boolean(req.body?.withConsent);
    const rows = parseCsv(csvText);
    let imported = 0;
    let consented = 0;
    const skipped: string[] = [];

    for (const row of rows) {
      const { id, isNew } = realDb.add(row, false);
      if (isNew) imported += 1;
      if (id && withConsent) {
        const checks: Array<['email' | 'whatsapp', 'consent_email_proof' | 'consent_wa_proof']> = [
          ['email', 'consent_email_proof'],
          ['whatsapp', 'consent_wa_proof'],
        ];
        for (const [channel, key] of checks) {
          const proof = (row[key] ?? '').trim();
          if (proof) {
            try {
              realDb.consent(id, channel, proof);
              consented += 1;
            } catch (err) {
              skipped.push(`Lead ${id} (${channel}): ${err instanceof Error ? err.message : 'invalid'}`);
            }
          }
        }
      }
    }
    res.json({ imported, consented, skipped });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Import error' });
  }
});

app.post('/api/leads/:id/consent', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode ?? 'real');
    const id = Number(req.params.id);
    const channel = req.body?.channel as 'email' | 'whatsapp';
    const proof = String(req.body?.proof ?? '');
    db.consent(id, channel, proof);
    res.json({ ok: true, id, channel });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Consent error' });
  }
});

app.post('/api/leads/:id/stop', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode);
    const id = Number(req.params.id);
    db.stop(id);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Stop error' });
  }
});

app.post('/api/leads/:id/reply', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode);
    const id = Number(req.params.id);
    const channel = String(req.body?.channel ?? 'manual') as Channel;
    if (!['email', 'whatsapp', 'manual'].includes(channel)) {
      res.status(400).json({ error: 'Invalid channel' });
      return;
    }
    const body = String(req.body?.body ?? '');
    const ref =
      String(req.body?.ref ?? '').trim() ||
      crypto.createHash('sha256').update(`${id}${channel}${body}`).digest('hex');
    const result = recordReply(db, config, id, channel, body, `manual:${ref}`);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Reply error' });
  }
});

app.post('/api/leads/:id/status', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode ?? 'real');
    const id = Number(req.params.id);
    const stage = String(req.body?.stage ?? '');
    const proof = String(req.body?.proof ?? '').trim();
    const allowed = ['meeting_booked', 'closed_won', 'closed_lost', 'later', 'needs_review'];
    if (!allowed.includes(stage)) {
      res.status(400).json({ error: 'Invalid stage' });
      return;
    }
    const lead = db.getLead(id);
    if (!lead || lead.demo || lead.suppression) throw new Error('No eligible real lead');
    if (proof.length < 12) throw new Error('Record meaningful evidence');
    lead.stage = stage;
    lead.updated_at = nowIso();
    db.audit('status', proof, id);
    res.json({ ok: true, id, stage });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Status error' });
  }
});

app.post('/api/leads/:id/bant', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode ?? 'real');
    const id = Number(req.params.id);
    const dimension = String(req.body?.dimension ?? '') as 'budget' | 'authority' | 'need' | 'timeline';
    const proof = String(req.body?.proof ?? '').trim();
    if (!['budget', 'authority', 'need', 'timeline'].includes(dimension)) {
      res.status(400).json({ error: 'Invalid BANT dimension' });
      return;
    }
    const lead = db.getLead(id);
    if (!lead || lead.demo || lead.suppression) throw new Error('No eligible real lead');
    if (proof.length < 12) throw new Error('Record meaningful evidence');
    lead[dimension] = 1;
    lead.updated_at = nowIso();
    db.audit('bant', proof, id);
    res.json({ ok: true, id, dimension });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'BANT error' });
  }
});

app.post('/api/messages/:id/approve', (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode ?? 'real');
    const id = Number(req.params.id);
    const m = db.getMessage(id);
    if (!m || (m.status !== 'draft' && m.status !== 'approved')) throw new Error('No active draft');
    const lead = db.getLead(m.lead_id);
    if (m.channel !== 'email' && m.channel !== 'whatsapp') throw new Error('No contact channel');
    if (m.channel === 'whatsapp' && !isWhatsAppEnabled(config)) {
      throw new Error('WhatsApp is disabled (Phase 01: email-only automation)');
    }
    const check = eligible(db, lead, m.channel);
    if (!check.ok) throw new Error(check.reason);
    if (m.channel === 'whatsapp' && m.mode !== 'template') {
      throw new Error('Use approved WhatsApp template, not arbitrary AI text');
    }
    m.approved = 1;
    m.status = 'approved';
    if (m.source_provider === 'template_fallback') {
      m.source_provider = 'template_manual_approved';
    }
    db.audit('approved', 'Operator approved draft', m.lead_id);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Approve error' });
  }
});

app.post('/api/messages/:id/regenerate', async (req, res) => {
  try {
    const { db } = pickDb(req.body?.mode ?? 'real');
    const id = Number(req.params.id);
    const model = new Model(config, { db });
    const out = await regenerateDraft(db, config, model, id);
    if (!out.regenerated) {
      res.status(409).json(out);
      return;
    }
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Regenerate error' });
  }
});

app.get('/api/messages/:id/compose', (req, res) => {
  try {
    const { db } = pickDb(req.query.mode ?? 'real');
    const id = Number(req.params.id);
    res.json(buildComposeUrl(db, id));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Compose error' });
  }
});

app.post('/api/send', async (req, res) => {
  try {
    const live = Boolean(req.body?.live);
    const confirmed = Boolean(req.body?.confirmed);
    const eff = effectiveConfig();
    if (live && !confirmed) {
      res.status(400).json({ error: 'Explicit confirmation is required before live sending' });
      return;
    }
    if (live && !(eff.yes('LIVE_SEND') && eff.yes('AUTO_SEND') && eff.yes('CAMPAIGN_APPROVED'))) {
      res.status(400).json({
        error: 'Live sending disabled by server environment (LIVE_SEND/AUTO_SEND/CAMPAIGN_APPROVED must be true)',
      });
      return;
    }
    const sent = await dispatchMessages(realDb, eff, live, { stateFile });
    persistState();
    res.json({ sent_accepted: sent });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Send error' });
  }
});

app.get('/api/smtp/status', (_req, res) => {
  try {
    const router = new SmtpRouter(effectiveConfig());
    res.json(router.status(realDb));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SMTP status error' });
  }
});

app.post('/api/smtp/verify', async (req, res) => {
  try {
    const profileId = String(req.body?.profile ?? 'primary').trim();
    const router = new SmtpRouter(effectiveConfig());
    const result = await router.verifyProfile(profileId);
    smtpTestResults.set(profileId, { ok: result.ok, error: result.error });
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SMTP verify error' });
  }
});

app.post('/api/smtp/route', (req, res) => {
  try {
    const leadId = Number(req.body?.leadId);
    const profile = String(req.body?.profile ?? '').trim();
    const router = new SmtpRouter(effectiveConfig());
    router.assign(realDb, leadId, profile);
    persistState();
    res.json({ ok: true, leadId, profile });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SMTP route error' });
  }
});

app.post('/api/smtp/resume', (req, res) => {
  try {
    const scope = String(req.body?.scope ?? '').trim();
    if (!scope) throw new Error('scope is required');
    const router = new SmtpRouter(effectiveConfig());
    const resumed = router.resumeScope(realDb, scope);
    persistState();
    res.json({ ok: true, scope, resumed });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SMTP resume error' });
  }
});

app.get('/api/whatsapp/status', (_req, res) => {
  try {
    const waRouter = new WhatsAppRouter(effectiveConfig());
    res.json(waRouter.status(realDb));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'WhatsApp status error' });
  }
});

app.post('/api/whatsapp/verify', async (req, res) => {
  try {
    const profileId = String(req.body?.profile ?? 'primary').trim();
    const waRouter = new WhatsAppRouter(effectiveConfig());
    const result = await waRouter.verifyProfile(realDb, profileId);
    persistState();
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'WhatsApp verify error' });
  }
});

app.post('/api/whatsapp/route', (req, res) => {
  try {
    const leadId = Number(req.body?.leadId);
    const profile = String(req.body?.profile ?? '').trim();
    const waRouter = new WhatsAppRouter(effectiveConfig());
    waRouter.assign(realDb, leadId, profile);
    persistState();
    res.json({ ok: true, leadId, profile });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'WhatsApp route error' });
  }
});

app.post('/api/whatsapp/resume', (req, res) => {
  try {
    const scope = String(req.body?.scope ?? '').trim();
    if (!scope) throw new Error('scope is required');
    const waRouter = new WhatsAppRouter(effectiveConfig());
    const resumed = waRouter.resumeScope(realDb, scope);
    persistState();
    res.json({ ok: true, scope, resumed });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'WhatsApp resume error' });
  }
});

// Centralized Gmail Reply-To inbox integration (client-side OAuth access token via HTTPS).
app.get('/api/gmail/config', (_req, res) => {
  res.json(loadGmailPublicConfig(effectiveConfig()));
});

app.get('/api/gmail/status', (_req, res) => {
  res.json({
    ...gmailState,
    configured: loadGmailPublicConfig(effectiveConfig()).configured,
  });
});

app.post('/api/gmail/sync', async (req, res) => {
  const token = typeof req.headers['x-gmail-access-token'] === 'string'
    ? req.headers['x-gmail-access-token'].trim()
    : '';
  if (!token) {
    res.status(401).json({ error: 'Gmail authorization required (sign in with Google first)' });
    return;
  }
  const out = await syncGmailReplies(realDb, effectiveConfig(), token, gmailState);
  persistState();
  res.status(out.ok ? 200 : 502).json(out);
});

app.get('/api/readiness', (_req, res) => {
  res.json(
    buildReadinessReport({
      db: realDb,
      cfg: effectiveConfig(),
      worker,
      sqliteStore,
      gmailState,
      smtpTestResults,
    }),
  );
});

app.post('/api/db/backup', (_req, res) => {
  if (!sqliteStore) {
    res.status(400).json({ error: 'SQLite store is not active' });
    return;
  }
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const out = sqliteStore.backupTo(`backups/msg_saathi-${stamp}.sqlite3`);
    realDb.audit('db_backup', `Backup created (${out.bytes} bytes)`);
    persistState();
    res.json({ ok: true, file: out.path.split('/').pop(), bytes: out.bytes });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup failed' });
  }
});

// IMAP reply polling is unavailable in hosted Node.js runtime (outbound raw TCP blocked).
app.post('/api/poll', (_req, res) => {
  res.status(501).json({
    error: 'IMAP polling requires direct TCP and is not supported in this runtime. Use Gmail OAuth sync or manual reply import.',
  });
});

app.get('/api/export', (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="export.csv"');
  res.send(exportCsv(realDb));
});

app.get('/api/metrics', (req, res) => {
  const { db } = pickDb(req.query.mode);
  res.json(computeMetrics(db, config));
});

app.get('/api/llm/status', (_req, res) => {
  const liveCfg = effectiveConfig();
  const model = new Model(liveCfg, { db: realDb });
  res.json({
    provider: liveCfg.get('LLM_PROVIDER', 'gemini').toLowerCase() === 'rules' ? 'rules' : 'gemini',
    model: liveCfg.get('GEMINI_MODEL', 'gemini-2.5-flash'),
    cacheEntries: realDb.aiCache.size,
    ...model.getStats(),
  });
});

app.get('/api/worker/status', (_req, res) => {
  res.json(worker.getStatus());
});

app.post('/api/worker/start', (_req, res) => {
  const out = worker.start();
  res.json({ ...out, status: worker.getStatus() });
});

app.post('/api/worker/pause', (_req, res) => {
  const out = worker.pause();
  res.json({ ...out, status: worker.getStatus() });
});

app.post('/api/worker/resume', (_req, res) => {
  const out = worker.resume();
  res.json({ ...out, status: worker.getStatus() });
});

app.post('/api/worker/stop', async (_req, res) => {
  const out = await worker.stop();
  res.json({ ...out, status: worker.getStatus() });
});

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
const server = app.listen(port, host, () => {
  console.log(`MSG Saathi Sales Agent running on http://${host}:${port}`);
});

async function shutdown() {
  await worker.stop();
  persistState();
  sqliteStore?.close();
  server.close(() => process.exit(0));
}
process.on('SIGTERM', () => {
  void shutdown();
});
process.on('SIGINT', () => {
  void shutdown();
});
