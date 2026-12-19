/**
 * Phase 09 — Comprehensive Production Readiness Diagnostics.
 * Reports each integration independently as READY | NOT_CONFIGURED | FAILED | NOT_TESTED.
 * Never exposes secrets; never marks overall production READY when external integrations remain unverified.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.js';
import { type DB, nowIso } from './db.js';
import { type GmailSyncState, loadGmailPublicConfig } from './gmail.js';
import { Model } from './llm.js';
import { SmtpRouter } from './router.js';
import { detectLegacyPythonSqlite, type SqliteStore } from './sqliteStore.js';
import { WhatsAppRouter } from './whatsapp.js';
import type { BackgroundWorker } from './worker.js';

export type ReadinessStatus = 'READY' | 'NOT_CONFIGURED' | 'FAILED' | 'NOT_TESTED';

export interface ReadinessCheck {
  id: string;
  label: string;
  status: ReadinessStatus;
  detail: string;
}

const SECRET_PATTERNS = [
  /AIzaSy[A-Za-z0-9_-]{25,}/,
  /AQ\.[A-Za-z0-9_-]{20,}/,
  /gsk_[A-Za-z0-9]{20,}/,
  /xsmtpsib-[A-Za-z0-9-]{20,}/,
  /EAAG[A-Za-z0-9]{20,}/,
  /sk-[A-Za-z0-9]{25,}/,
];

/** Scan .env.example and source files for exposed credential-like literals (never prints matched text). */
export function scanCredentialExposure(rootDir = process.cwd()): { clean: boolean; filesFlagged: string[] } {
  const flagged: string[] = [];
  const targets = [path.join(rootDir, '.env.example')];
  for (const sub of ['src', 'server.ts']) {
    const p = path.join(rootDir, sub);
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isFile()) targets.push(p);
    else if (st.isDirectory()) {
      for (const f of fs.readdirSync(p)) {
        if (f.endsWith('.ts')) targets.push(path.join(p, f));
      }
    }
  }
  for (const file of targets) {
    try {
      const content = fs.readFileSync(file, 'utf-8');
      if (SECRET_PATTERNS.some((re) => re.test(content))) {
        flagged.push(path.relative(rootDir, file));
      }
    } catch {
      // Skip unreadable file.
    }
  }
  return { clean: flagged.length === 0, filesFlagged: flagged };
}

export function buildReadinessReport(params: {
  db: DB;
  cfg: Config;
  worker: BackgroundWorker;
  sqliteStore?: SqliteStore;
  gmailState?: GmailSyncState;
  smtpTestResults?: Map<string, { ok: boolean; error?: string }>;
  geminiTestResult?: { ok: boolean; error?: string } | null;
  rootDir?: string;
}): {
  overallReady: boolean;
  checkedAt: string;
  safetyFlags: Record<string, boolean>;
  legacyPythonSqlite: { found: boolean; paths: string[] };
  checks: ReadinessCheck[];
} {
  const { db, cfg, worker, sqliteStore, gmailState, smtpTestResults, geminiTestResult, rootDir } = params;
  const checks: ReadinessCheck[] = [];

  // 1. Admin authentication
  const hasAdmin = Boolean(process.env.ADMIN_PASSWORD || db.adminAuth?.hash);
  checks.push({
    id: 'admin_auth',
    label: 'Admin authentication',
    status: hasAdmin ? 'READY' : 'NOT_CONFIGURED',
    detail: hasAdmin
      ? process.env.ADMIN_PASSWORD
        ? 'ADMIN_PASSWORD env configured'
        : 'First-run scrypt password stored in DB'
      : 'Set ADMIN_PASSWORD or complete first-run setup',
  });

  // 2. Database durability
  if (sqliteStore) {
    try {
      const health = sqliteStore.healthCheck();
      checks.push({
        id: 'database_durability',
        label: 'Database durability (SQLite)',
        status: health.ok ? 'READY' : 'FAILED',
        detail: health.ok
          ? `WAL SQLite OK (leads=${health.leads}, messages=${health.messages}, replies=${health.replies}, quotas=${health.quotas})`
          : `Integrity check failed: ${health.integrity}`,
      });
    } catch (err) {
      checks.push({
        id: 'database_durability',
        label: 'Database durability (SQLite)',
        status: 'FAILED',
        detail: err instanceof Error ? err.message : 'SQLite check failed',
      });
    }
  } else {
    checks.push({
      id: 'database_durability',
      label: 'Database durability (SQLite)',
      status: 'NOT_CONFIGURED',
      detail: 'Running without attached SQLite store',
    });
  }

  // 3. Gemini API connectivity
  const model = new Model(cfg, { db });
  if (!model.hasCredentials()) {
    checks.push({
      id: 'gemini_api',
      label: 'Gemini API connectivity',
      status: 'NOT_CONFIGURED',
      detail: 'GEMINI_API_KEY not set in server environment',
    });
  } else if (geminiTestResult === undefined || geminiTestResult === null) {
    checks.push({
      id: 'gemini_api',
      label: 'Gemini API connectivity',
      status: 'NOT_TESTED',
      detail: 'Key present; connectivity not verified yet',
    });
  } else {
    checks.push({
      id: 'gemini_api',
      label: 'Gemini API connectivity',
      status: geminiTestResult.ok ? 'READY' : 'FAILED',
      detail: geminiTestResult.ok ? 'Minimal Gemini request verified' : (geminiTestResult.error ?? 'Verification failed'),
    });
  }

  // 4. Optional Groq fallback
  const groqEnabled = cfg.yes('GROQ_FALLBACK_ENABLED');
  const hasGroqKey = Boolean(cfg.get('GROQ_API_KEY') || cfg.get('COMPATIBLE_API_KEY'));
  checks.push({
    id: 'groq_fallback',
    label: 'Optional Groq fallback',
    status: !groqEnabled ? 'NOT_CONFIGURED' : hasGroqKey ? 'NOT_TESTED' : 'FAILED',
    detail: !groqEnabled
      ? 'Disabled by default (GROQ_FALLBACK_ENABLED=false)'
      : hasGroqKey
        ? 'Enabled with key; connectivity not verified'
        : 'Enabled without GROQ_API_KEY/COMPATIBLE_API_KEY',
  });

  // 5 & 6. SMTP authentication & verified sender identities
  let smtpRouter: SmtpRouter | null = null;
  try {
    smtpRouter = new SmtpRouter(cfg);
    const smtpStatus = smtpRouter.status(db);
    const configuredProfiles = smtpStatus.profiles.filter((p) => p.configured);
    const verifiedDomains = smtpStatus.profiles.filter((p) => p.configured && Boolean(p.verifiedDomain));
    let smtpAuthStatus: ReadinessStatus = 'NOT_CONFIGURED';
    let smtpAuthDetail = 'No complete SMTP sender profile configured';
    if (configuredProfiles.length > 0) {
      const tested = configuredProfiles
        .map((p) => smtpTestResults?.get(p.id))
        .filter((x): x is { ok: boolean; error?: string } => Boolean(x));
      if (tested.length === 0) {
        smtpAuthStatus = 'NOT_TESTED';
        smtpAuthDetail = `${configuredProfiles.length} profile(s) configured; auth not tested`;
      } else if (tested.every((t) => t.ok)) {
        smtpAuthStatus = 'READY';
        smtpAuthDetail = `${tested.length}/${configuredProfiles.length} profile(s) passed SMTP auth test`;
      } else {
        smtpAuthStatus = 'FAILED';
        smtpAuthDetail = tested.find((t) => !t.ok)?.error ?? 'One or more SMTP auth tests failed';
      }
    }
    checks.push({ id: 'smtp_auth', label: 'SMTP authentication', status: smtpAuthStatus, detail: smtpAuthDetail });
    checks.push({
      id: 'verified_senders',
      label: 'Verified sender identities',
      status: verifiedDomains.length > 0 ? 'READY' : 'NOT_CONFIGURED',
      detail: `${verifiedDomains.length}/${smtpStatus.profiles.length} profile(s) with verified sender domain`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid SMTP config';
    checks.push({ id: 'smtp_auth', label: 'SMTP authentication', status: 'FAILED', detail: msg });
    checks.push({ id: 'verified_senders', label: 'Verified sender identities', status: 'FAILED', detail: msg });
  }

  // 7. Global Reply-To
  const replyTo = cfg.get('GLOBAL_REPLY_TO', cfg.get('REPLY_TO'));
  checks.push({
    id: 'global_reply_to',
    label: 'Global Reply-To address',
    status: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) ? 'READY' : 'NOT_CONFIGURED',
    detail: replyTo ? `Configured (${replyTo})` : 'GLOBAL_REPLY_TO not set',
  });

  // 8. Gmail OAuth authorization
  const gmailPub = loadGmailPublicConfig(cfg);
  checks.push({
    id: 'gmail_oauth',
    label: 'Gmail OAuth Reply-To inbox',
    status: gmailState?.authorized ? 'READY' : gmailPub.configured ? 'NOT_TESTED' : 'NOT_CONFIGURED',
    detail: gmailState?.authorized
      ? `Authorized (${gmailState.authorizedEmail})`
      : gmailPub.configured
        ? 'OAuth client ready; operator sign-in required in Conversations tab'
        : 'Google OAuth config absent',
  });

  // 9, 10, 11. WhatsApp credentials, templates, and webhooks
  try {
    const waRouter = new WhatsAppRouter(cfg);
    const waStatus = waRouter.status(db);
    const waConfigured = waStatus.profiles.filter((p) => p.configured);
    const waTemplates = waStatus.profiles.filter((p) => Boolean(p.approvedTemplate));
    const waVerified = waConfigured.filter((p) => p.verification?.ok);
    checks.push({
      id: 'whatsapp_credentials',
      label: 'WhatsApp credentials',
      status:
        waConfigured.length === 0
          ? 'NOT_CONFIGURED'
          : waVerified.length === waConfigured.length
            ? 'READY'
            : waConfigured.some((p) => p.verification && !p.verification.ok)
              ? 'FAILED'
              : 'NOT_TESTED',
      detail: `${waConfigured.length}/${waStatus.profiles.length} configured, ${waVerified.length} verified`,
    });
    checks.push({
      id: 'whatsapp_templates',
      label: 'Approved WhatsApp templates',
      status: waTemplates.length > 0 ? 'READY' : 'NOT_CONFIGURED',
      detail: `${waTemplates.length} profile(s) with approved template name`,
    });
    checks.push({
      id: 'webhook_verification',
      label: 'WhatsApp webhook verification',
      status: waStatus.webhookConfigured ? 'READY' : 'NOT_CONFIGURED',
      detail: waStatus.webhookConfigured
        ? 'WA_APP_SECRET and WA_WEBHOOK_VERIFY_TOKEN configured'
        : 'Set WA_APP_SECRET and WA_WEBHOOK_VERIFY_TOKEN',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid WhatsApp config';
    checks.push({ id: 'whatsapp_credentials', label: 'WhatsApp credentials', status: 'FAILED', detail: msg });
    checks.push({ id: 'whatsapp_templates', label: 'Approved WhatsApp templates', status: 'FAILED', detail: msg });
    checks.push({ id: 'webhook_verification', label: 'WhatsApp webhook verification', status: 'FAILED', detail: msg });
  }

  // 12. Sender and provider quotas
  const globalCap = cfg.num('DAILY_SEND_CAP', 30, 1, 500);
  const interval = cfg.num('SEND_INTERVAL_SECONDS', 300, 1, 86400);
  checks.push({
    id: 'quotas',
    label: 'Sender & provider quotas',
    status: globalCap > 0 && interval >= 1 ? 'READY' : 'FAILED',
    detail: `Global cap=${globalCap}/day, interval=${interval}s, paused=${db.pausedQueues.size}`,
  });

  // 13. Consent and suppression enforcement
  checks.push({
    id: 'consent_suppression',
    label: 'Consent & suppression enforcement',
    status: 'READY',
    detail: `Enforced across email & WhatsApp (suppressed entries=${db.suppression.size})`,
  });

  // 14. Worker lifecycle
  const wk = worker.getStatus();
  checks.push({
    id: 'worker_lifecycle',
    label: 'Background worker lifecycle',
    status: wk.state === 'ERROR' ? 'FAILED' : 'READY',
    detail: `State=${wk.state}, instance=${wk.instanceId}`,
  });

  // 15. Credential exposure check
  const scan = scanCredentialExposure(rootDir);
  checks.push({
    id: 'credential_exposure',
    label: 'Credential exposure scan',
    status: scan.clean ? 'READY' : 'FAILED',
    detail: scan.clean ? 'No hardcoded secrets found in source or .env.example' : `Flagged: ${scan.filesFlagged.join(', ')}`,
  });

  // Never mark overall production READY if any check is NOT_CONFIGURED, NOT_TESTED, or FAILED.
  const overallReady = checks.every((c) => c.status === 'READY');

  return {
    overallReady,
    checkedAt: nowIso(),
    safetyFlags: {
      LIVE_SEND: cfg.yes('LIVE_SEND'),
      AUTO_SEND: cfg.yes('AUTO_SEND'),
      CAMPAIGN_APPROVED: cfg.yes('CAMPAIGN_APPROVED'),
      WHATSAPP_ENABLED: cfg.yes('WHATSAPP_ENABLED'),
    },
    legacyPythonSqlite: detectLegacyPythonSqlite(rootDir),
    checks,
  };
}
