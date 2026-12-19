/**
 * Phase 03 — Multi-SMTP sender router & quota manager:
 * - Up to 7 verified SMTP sender profiles (Brevo or standard authenticated TLS SMTP).
 * - One global Reply-To address enforced across all senders.
 * - Credentials read strictly from server-side environment variables (never returned or persisted).
 * - Per-sender, per-provider, and global daily quota counters (default global cap: 30).
 * - Default sending interval: 300 seconds.
 * - Purpose-based sender assignment; pauses affected queues on cap/rate-limit/restriction.
 * - Never rotates accounts to bypass quotas or provider blocks.
 * - Supports SMTP connection/authentication verification WITHOUT sending an email.
 */
import nodemailer from 'nodemailer';
import type { Config } from './config.js';
import { type DB, emailOk, nowIso } from './db.js';

export const MAX_SMTP_SENDERS = 7;
export const DEFAULT_GLOBAL_DAILY_CAP = 30;
export const DEFAULT_SEND_INTERVAL_SECONDS = 300;

export type SmtpProvider = 'brevo' | 'smtp';

export interface SmtpSenderProfile {
  id: string;
  prefix: string;
  provider: SmtpProvider;
  purpose: string;
  categories: string[];
  dailyCap: number;
  verifiedDomain: string;
}

export interface ResolvedSmtpConfig {
  id: string;
  provider: SmtpProvider;
  purpose: string;
  host: string;
  port: number;
  mode: 'starttls' | 'ssl';
  user: string;
  password: string;
  fromEmail: string;
  replyTo: string;
  dailyCap: number;
  providerDailyCap: number;
  verifiedDomain: string;
}

export interface SmtpTransport {
  verify(cfg: ResolvedSmtpConfig): Promise<{ ok: boolean; error?: string; code?: string }>;
  send(
    cfg: ResolvedSmtpConfig,
    message: { to: string; subject: string; body: string },
  ): Promise<{ outcome: 'accepted' | 'failed' | 'bounced' | 'uncertain'; remoteId?: string; error?: string; code?: string }>;
}

const FREE_MAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

function extractDomain(email: string): string {
  const parts = email.toLowerCase().split('@');
  return parts.length === 2 ? parts[1].trim() : '';
}

function sanitizeSmtpError(err: unknown, secrets: string[] = []): string {
  let msg = err instanceof Error ? err.message : String(err ?? 'SMTP error');
  for (const s of secrets) {
    if (s && s.length >= 4) msg = msg.split(s).join('[REDACTED]');
  }
  return msg
    .replace(/AUTH\s+(?:PLAIN|LOGIN)\s+\S+/gi, 'AUTH [REDACTED]')
    .replace(/PASS\s+\S+/gi, 'PASS [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function classifySmtpError(err: unknown): { outcome: 'failed' | 'bounced' | 'uncertain'; code: string; restrict: boolean } {
  const e = (err ?? {}) as { responseCode?: number; code?: string; message?: string };
  const status = typeof e.responseCode === 'number' ? e.responseCode : 0;
  const code = String(e.code ?? (status || 'SMTP_ERROR'));
  const msg = String(e.message ?? '');

  // Permanent recipient rejection -> bounced
  if (status === 550 || status === 551 || status === 552 || status === 553) {
    return { outcome: 'bounced', code: String(status), restrict: false };
  }
  // Auth failure / rate limit / quota / provider block -> failed + pause queue (never rotate!)
  if (
    status === 421 ||
    status === 429 ||
    status === 450 ||
    status === 451 ||
    status === 535 ||
    status === 554 ||
    /rate.?limit|quota|suspend|blocked|daily.?limit|too many|auth/i.test(msg)
  ) {
    return { outcome: 'failed', code: String(status || code), restrict: true };
  }
  // Network drop after connection may have accepted data -> uncertain (never auto-retry!)
  if (/ECONNRESET|ETIMEDOUT|ESOCKET|socket|timeout|closed/i.test(code + ' ' + msg)) {
    return { outcome: 'uncertain', code, restrict: false };
  }
  return { outcome: 'failed', code, restrict: false };
}

export function createNodemailerTransport(): SmtpTransport {
  function buildTransporter(cfg: ResolvedSmtpConfig) {
    const secure = cfg.mode === 'ssl';
    return nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure,
      requireTLS: !secure, // Enforce TLS on STARTTLS (587) — never plaintext auth.
      auth: {
        user: cfg.user,
        pass: cfg.password,
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      tls: { minVersion: 'TLSv1.2' },
    });
  }

  return {
    async verify(cfg) {
      const tx = buildTransporter(cfg);
      try {
        await tx.verify();
        return { ok: true };
      } catch (err) {
        const cls = classifySmtpError(err);
        return { ok: false, code: cls.code, error: sanitizeSmtpError(err, [cfg.password, cfg.user]) };
      } finally {
        tx.close();
      }
    },
    async send(cfg, message) {
      const tx = buildTransporter(cfg);
      try {
        const info = await tx.sendMail({
          from: cfg.fromEmail,
          to: message.to,
          replyTo: cfg.replyTo || undefined,
          subject: message.subject,
          text: message.body,
        });
        const accepted = Array.isArray(info.accepted) && info.accepted.length > 0;
        if (!accepted) {
          return {
            outcome: 'bounced',
            code: 'RECIPIENT_REJECTED',
            error: 'SMTP server did not accept recipient',
          };
        }
        return { outcome: 'accepted', remoteId: String(info.messageId ?? 'smtp-accepted').slice(0, 200) };
      } catch (err) {
        const cls = classifySmtpError(err);
        return {
          outcome: cls.outcome,
          code: cls.code,
          error: sanitizeSmtpError(err, [cfg.password, cfg.user]),
        };
      } finally {
        tx.close();
      }
    },
  };
}

export class SmtpRouter {
  private cfg: Config;
  readonly profiles = new Map<string, SmtpSenderProfile>();
  readonly globalDailyCap: number;
  readonly sendIntervalSeconds: number;
  readonly globalReplyTo: string;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.globalDailyCap = cfg.num('DAILY_SEND_CAP', DEFAULT_GLOBAL_DAILY_CAP, 1, 500);
    this.sendIntervalSeconds = cfg.num('SEND_INTERVAL_SECONDS', DEFAULT_SEND_INTERVAL_SECONDS, 0, 86400);
    const replyTo = cfg.get('GLOBAL_REPLY_TO') || cfg.get('REPLY_TO');
    this.globalReplyTo = replyTo && emailOk(replyTo) ? replyTo.toLowerCase() : '';
    this.loadProfiles();
  }

  private loadProfiles(): void {
    const raw = this.cfg.get('SMTP_PROFILES_JSON');
    if (raw) {
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list) || list.length > MAX_SMTP_SENDERS) {
        throw new Error(`SMTP_PROFILES_JSON must be an array of at most ${MAX_SMTP_SENDERS} profiles`);
      }
      for (const item of list) {
        const p = item as Partial<SmtpSenderProfile>;
        const id = String(p.id ?? '').trim();
        const prefix = String(p.prefix ?? '').trim();
        const provider: SmtpProvider = p.provider === 'brevo' ? 'brevo' : 'smtp';
        if (!/^[a-z][a-z0-9_-]{0,30}$/.test(id) || this.profiles.has(id)) {
          throw new Error(`Invalid or duplicate SMTP sender id: ${id}`);
        }
        if (!/^[A-Z][A-Z0-9_]{0,30}$/.test(prefix)) {
          throw new Error(`Invalid env prefix for sender ${id}`);
        }
        const purpose = String(p.purpose ?? '').trim();
        if (!purpose) throw new Error(`Sender ${id} requires an explicit business purpose`);
        const categories = Array.isArray(p.categories)
          ? p.categories.map((c) => String(c).trim().toLowerCase()).filter((c) => c && !c.includes('*'))
          : [];
        const dailyCap = Math.max(1, Math.min(this.globalDailyCap, Number(p.dailyCap ?? this.globalDailyCap)));
        this.profiles.set(id, {
          id,
          prefix,
          provider,
          purpose,
          categories,
          dailyCap,
          verifiedDomain: String(p.verifiedDomain ?? '').trim().toLowerCase(),
        });
      }
      return;
    }

    // Fallback single primary profile driven by base SMTP_* env vars.
    const host = this.cfg.get('SMTP_HOST');
    const provider: SmtpProvider = host.toLowerCase().includes('brevo') ? 'brevo' : 'smtp';
    this.profiles.set('primary', {
      id: 'primary',
      prefix: '',
      provider,
      purpose: 'Primary opted-in email outreach',
      categories: [],
      dailyCap: this.globalDailyCap,
      verifiedDomain: this.cfg.get('VERIFIED_SENDER_DOMAIN').toLowerCase(),
    });
  }

  private envKey(profile: SmtpSenderProfile, name: string): string {
    return profile.prefix ? `${profile.prefix}_${name}` : name;
  }

  resolveProfile(id: string): ResolvedSmtpConfig {
    const profile = this.profiles.get(id);
    if (!profile) throw new Error(`Unknown SMTP sender profile: ${id}`);

    const host = this.cfg.get(this.envKey(profile, 'SMTP_HOST'));
    const portRaw = this.cfg.get(this.envKey(profile, 'SMTP_PORT'), '587');
    const port = Number.parseInt(portRaw, 10);
    const modeRaw = this.cfg.get(this.envKey(profile, 'SMTP_MODE'), 'starttls').toLowerCase();
    const mode: 'starttls' | 'ssl' = modeRaw === 'ssl' ? 'ssl' : 'starttls';
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid SMTP_PORT for profile ${id}`);
    }
    const user = this.cfg.get(this.envKey(profile, 'SMTP_USER'));
    const password = this.cfg.get(this.envKey(profile, 'SMTP_PASSWORD'));
    const fromEmail = this.cfg.get(this.envKey(profile, 'FROM_EMAIL')).toLowerCase();
    if (!host || !user || !password || !emailOk(fromEmail)) {
      throw new Error(`Incomplete server-side SMTP credentials for profile ${id}`);
    }

    // Verified business-domain check when configured (never silently bypass).
    const fromDomain = extractDomain(fromEmail);
    const requiredDomain =
      profile.verifiedDomain || this.cfg.get('VERIFIED_SENDER_DOMAIN').toLowerCase();
    if (requiredDomain) {
      if (fromDomain !== requiredDomain && !fromDomain.endsWith(`.${requiredDomain}`)) {
        throw new Error(`Sender ${id} domain (${fromDomain}) does not match verified domain (${requiredDomain})`);
      }
    }
    if (this.cfg.yes('REQUIRE_BUSINESS_DOMAIN') && FREE_MAIL_DOMAINS.has(fromDomain)) {
      throw new Error(`Sender ${id} must use a verified business domain, not ${fromDomain}`);
    }

    const providerDailyCap = this.cfg.num(
      `${profile.provider.toUpperCase()}_DAILY_CAP`,
      this.globalDailyCap,
      1,
      500,
    );

    return {
      id: profile.id,
      provider: profile.provider,
      purpose: profile.purpose,
      host,
      port,
      mode,
      user,
      password,
      fromEmail,
      replyTo: this.globalReplyTo,
      dailyCap: profile.dailyCap,
      providerDailyCap,
      verifiedDomain: requiredDomain || fromDomain,
    };
  }

  /** Purpose-based sender assignment; locks identity after first delivery attempt (never rotates). */
  assign(db: DB, leadId: number, profileId: string): void {
    const profile = this.profiles.get(profileId);
    if (!profile) throw new Error(`Unknown SMTP sender profile: ${profileId}`);
    const lead = db.getLead(leadId);
    if (!lead || lead.demo || lead.suppression) throw new Error('Lead unavailable');
    const attempted = db.messages.find(
      (m) =>
        m.lead_id === leadId &&
        m.channel === 'email' &&
        ['sending', 'sent', 'failed', 'bounced', 'uncertain'].includes(m.status),
    );
    if (attempted && attempted.sender_profile !== profileId) {
      throw new Error('Sender locked after delivery attempt; no automatic identity rotation');
    }
    db.routes.set(`${leadId}:email`, profileId);
    db.audit('sender_route', `email: ${profileId} (${profile.purpose})`, leadId);
  }

  resolveForLead(db: DB, leadId: number): ResolvedSmtpConfig {
    const assigned = db.routes.get(`${leadId}:email`);
    if (assigned) return this.resolveProfile(assigned);

    const lead = db.getLead(leadId);
    const category = (lead?.category ?? '').trim().toLowerCase();
    if (category) {
      const matches = [...this.profiles.values()].filter((p) => p.categories.includes(category));
      if (matches.length === 1) {
        const chosen = matches[0].id;
        db.routes.set(`${leadId}:email`, chosen);
        return this.resolveProfile(chosen);
      }
      if (matches.length > 1) {
        throw new Error(`Ambiguous purpose-based sender route for category "${category}"`);
      }
    }
    if (this.profiles.has('primary')) return this.resolveProfile('primary');
    throw new Error('No explicit authorized sender route assigned for lead');
  }

  /** Check global, provider, sender quotas, pause flags, and 300s interval without rotating. */
  checkQuota(
    db: DB,
    resolved: ResolvedSmtpConfig,
    day = nowIso().slice(0, 10),
    nowMs = Date.now(),
  ): { allowed: boolean; pauseScope?: string; reason?: string } {
    for (const scope of ['global', `provider:${resolved.provider}`, `sender:${resolved.id}`]) {
      const paused = db.pausedQueues.get(scope);
      if (paused) return { allowed: false, pauseScope: scope, reason: `Paused (${paused.reason})` };
    }

    const globalUsed = db.quotaCounts.global.get(day) ?? 0;
    if (globalUsed >= this.globalDailyCap) {
      return {
        allowed: false,
        pauseScope: 'global',
        reason: `Global daily quota reached (${globalUsed}/${this.globalDailyCap})`,
      };
    }

    const providerKey = `${day}:${resolved.provider}`;
    const providerUsed = db.quotaCounts.provider.get(providerKey) ?? 0;
    if (providerUsed >= resolved.providerDailyCap) {
      return {
        allowed: false,
        pauseScope: `provider:${resolved.provider}`,
        reason: `Provider ${resolved.provider} daily quota reached (${providerUsed}/${resolved.providerDailyCap})`,
      };
    }

    const senderKey = `${day}:${resolved.id}`;
    const senderUsed = db.quotaCounts.sender.get(senderKey) ?? 0;
    if (senderUsed >= resolved.dailyCap) {
      return {
        allowed: false,
        pauseScope: `sender:${resolved.id}`,
        reason: `Sender ${resolved.id} daily quota reached (${senderUsed}/${resolved.dailyCap})`,
      };
    }

    const lastGlobal = db.lastSentAt.get('global') ?? 0;
    const minIntervalMs = this.sendIntervalSeconds * 1000;
    if (minIntervalMs > 0 && lastGlobal > 0 && nowMs - lastGlobal < minIntervalMs) {
      const waitSec = Math.ceil((minIntervalMs - (nowMs - lastGlobal)) / 1000);
      return { allowed: false, reason: `Sending interval active (${waitSec}s remaining)` };
    }

    return { allowed: true };
  }

  recordAttempt(db: DB, resolved: ResolvedSmtpConfig, day = nowIso().slice(0, 10), nowMs = Date.now()): void {
    db.quotaCounts.global.set(day, (db.quotaCounts.global.get(day) ?? 0) + 1);
    const pk = `${day}:${resolved.provider}`;
    db.quotaCounts.provider.set(pk, (db.quotaCounts.provider.get(pk) ?? 0) + 1);
    const sk = `${day}:${resolved.id}`;
    db.quotaCounts.sender.set(sk, (db.quotaCounts.sender.get(sk) ?? 0) + 1);
    db.lastSentAt.set('global', nowMs);
    db.lastSentAt.set(resolved.id, nowMs);
  }

  pauseScope(db: DB, scope: string, reason: string): void {
    if (!db.pausedQueues.has(scope)) {
      db.pausedQueues.set(scope, { reason, paused_at: nowIso() });
      db.audit('queue_paused', `${scope}: ${reason}`);
    }
  }

  resumeScope(db: DB, scope: string): boolean {
    const removed = db.pausedQueues.delete(scope);
    if (removed) db.audit('queue_resumed', scope);
    return removed;
  }

  /** Safe non-secret summary of profiles, quotas, and pause flags for API inspection. */
  status(db: DB, day = nowIso().slice(0, 10)) {
    return {
      day,
      globalDailyCap: this.globalDailyCap,
      globalUsed: db.quotaCounts.global.get(day) ?? 0,
      sendIntervalSeconds: this.sendIntervalSeconds,
      globalReplyTo: this.globalReplyTo || 'not configured',
      pausedQueues: Object.fromEntries(db.pausedQueues),
      profiles: [...this.profiles.values()].map((p) => {
        let configured = false;
        let verifiedDomain = p.verifiedDomain;
        try {
          const r = this.resolveProfile(p.id);
          configured = true;
          verifiedDomain = r.verifiedDomain;
        } catch {
          configured = false;
        }
        return {
          id: p.id,
          provider: p.provider,
          purpose: p.purpose,
          categories: p.categories,
          dailyCap: p.dailyCap,
          usedToday: db.quotaCounts.sender.get(`${day}:${p.id}`) ?? 0,
          providerUsedToday: db.quotaCounts.provider.get(`${day}:${p.provider}`) ?? 0,
          verifiedDomain,
          configured,
        };
      }),
    };
  }

  /** Verify SMTP connection & authentication without sending any email. */
  async verifyProfile(id: string, transport: SmtpTransport = createNodemailerTransport()) {
    const resolved = this.resolveProfile(id);
    const result = await transport.verify(resolved);
    return {
      id: resolved.id,
      provider: resolved.provider,
      host: resolved.host,
      port: resolved.port,
      mode: resolved.mode,
      fromEmail: resolved.fromEmail,
      replyTo: resolved.replyTo,
      ...result,
    };
  }
}
