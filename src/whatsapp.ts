/**
 * Phase 07 — Official Meta WhatsApp Cloud API integration (lightweight HTTP, zero unofficial automation).
 * - Multi-number authorized business profiles via WA_PROFILES_JSON (up to 7) or primary env vars.
 * - Server-side secrets only (never returned, logged, or persisted).
 * - Profile connectivity check via Graph API GET without sending messages.
 * - Approved template enforcement for business-initiated messages; 24-hour customer service window for free-form replies.
 * - Webhook hub challenge verification + fail-closed HMAC-SHA256 signature validation + replay deduplication.
 * - Per-number, per-WABA (business portfolio), and global daily quota tracking.
 * - Pauses affected queues on rate limit / restriction / quality block; NEVER switches numbers to bypass.
 * - High-quality, explicitly opted-in leads only. Never auto-retries uncertain deliveries.
 */
import crypto from 'node:crypto';
import type { Config } from './config.js';
import { type DB, normalizedPhone, nowIso } from './db.js';
import { sanitizeErrorMessage } from './llm.js';
import { recordReply } from './replies.js';
import { DEFAULT_GLOBAL_DAILY_CAP } from './router.js';

export const MAX_WA_NUMBERS = 7;
export const DEFAULT_WA_API_VERSION = 'v21.0';
export const DEFAULT_WA_MIN_LEAD_SCORE = 80;
export const CUSTOMER_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PROCESSED_EVENTS = 2000;

export interface WaNumberProfile {
  id: string;
  prefix: string;
  purpose: string;
  categories: string[];
  dailyCap: number;
  wabaId: string;
  approvedTemplate: string;
  templateLanguage: string;
}

export interface ResolvedWaConfig {
  id: string;
  purpose: string;
  accessToken: string;
  phoneNumberId: string;
  wabaId: string;
  apiVersion: string;
  dailyCap: number;
  wabaDailyCap: number;
  approvedTemplate: string;
  templateLanguage: string;
}

export interface WaVerifyResult {
  ok: boolean;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  messagingLimitTier?: string;
  code?: string;
  error?: string;
}

export interface WaSendResult {
  outcome: 'accepted' | 'failed' | 'uncertain';
  remoteId?: string;
  code?: string;
  error?: string;
  restrictScope?: 'number' | 'waba' | null;
}

export interface WhatsAppTransport {
  verify(cfg: ResolvedWaConfig): Promise<WaVerifyResult>;
  sendTemplate(
    cfg: ResolvedWaConfig,
    params: { to: string; templateName: string; languageCode: string },
  ): Promise<WaSendResult>;
  sendText(cfg: ResolvedWaConfig, params: { to: string; body: string }): Promise<WaSendResult>;
}

const RESTRICT_NUMBER_CODES = new Set(['131048', '131056', '131031', '190', '368']);
const RESTRICT_WABA_CODES = new Set(['80007', '130429', '4', '17']);

function classifyMetaError(status: number, metaCode: string, message: string): {
  outcome: 'failed' | 'uncertain';
  restrictScope: 'number' | 'waba' | null;
} {
  if (RESTRICT_WABA_CODES.has(metaCode) || status === 429) {
    return { outcome: 'failed', restrictScope: 'waba' };
  }
  if (RESTRICT_NUMBER_CODES.has(metaCode) || status === 401 || status === 403 || /rate|limit|quality|spam|restrict|suspend|blocked/i.test(message)) {
    return { outcome: 'failed', restrictScope: 'number' };
  }
  if (status >= 500 || status === 0) {
    return { outcome: 'uncertain', restrictScope: null };
  }
  return { outcome: 'failed', restrictScope: null };
}

function validateApiVersion(ver: string): string {
  const clean = (ver || DEFAULT_WA_API_VERSION).trim();
  if (!/^v\d+\.\d+$/.test(clean)) {
    throw new Error(`Invalid WA_API_VERSION: ${clean}`);
  }
  return clean;
}

function validateNumericId(id: string, label: string): string {
  const clean = id.trim();
  if (!/^\d{5,30}$/.test(clean)) {
    throw new Error(`Invalid ${label}: must be numeric digits`);
  }
  return clean;
}

export function createMetaWhatsAppTransport(fetchFn: typeof fetch = globalThis.fetch): WhatsAppTransport {
  async function requestJson(url: string, init: RequestInit, token: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetchFn(url, { ...init, signal: controller.signal });
      const text = await res.text();
      if (text.length > 1_000_000) throw new Error('Oversized Meta API response');
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = { error: { message: sanitizeErrorMessage(text, [token]) } };
      }
      return { status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async verify(cfg) {
      const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier`;
      try {
        const { status, json } = await requestJson(
          url,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${cfg.accessToken}`, Accept: 'application/json' },
          },
          cfg.accessToken,
        );
        if (status < 200 || status >= 300) {
          const errObj = (json.error ?? {}) as { code?: unknown; message?: unknown };
          const code = String(errObj.code ?? status);
          const msg = sanitizeErrorMessage(errObj.message ?? `Meta HTTP ${status}`, [cfg.accessToken]);
          return { ok: false, code, error: msg };
        }
        return {
          ok: true,
          displayPhoneNumber: typeof json.display_phone_number === 'string' ? json.display_phone_number : undefined,
          verifiedName: typeof json.verified_name === 'string' ? json.verified_name : undefined,
          qualityRating: typeof json.quality_rating === 'string' ? json.quality_rating : undefined,
          messagingLimitTier: typeof json.messaging_limit_tier === 'string' ? json.messaging_limit_tier : undefined,
        };
      } catch (err) {
        return {
          ok: false,
          code: 'NETWORK',
          error: sanitizeErrorMessage(err, [cfg.accessToken]),
        };
      }
    },

    async sendTemplate(cfg, params) {
      const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`;
      try {
        const { status, json } = await requestJson(
          url,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfg.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: params.to.replace(/^\+/, ''),
              type: 'template',
              template: {
                name: params.templateName,
                language: { code: params.languageCode || 'en_US' },
              },
            }),
          },
          cfg.accessToken,
        );
        if (status >= 200 && status < 300) {
          const msgs = json.messages as Array<{ id?: string }> | undefined;
          return { outcome: 'accepted', remoteId: String(msgs?.[0]?.id ?? 'wa-accepted').slice(0, 200) };
        }
        const errObj = (json.error ?? {}) as { code?: unknown; message?: unknown };
        const code = String(errObj.code ?? status);
        const msg = sanitizeErrorMessage(errObj.message ?? `Meta HTTP ${status}`, [cfg.accessToken]);
        const cls = classifyMetaError(status, code, msg);
        return { outcome: cls.outcome, code, error: msg, restrictScope: cls.restrictScope };
      } catch (err) {
        return {
          outcome: 'uncertain',
          code: 'TIMEOUT',
          error: sanitizeErrorMessage(err, [cfg.accessToken]),
          restrictScope: null,
        };
      }
    },

    async sendText(cfg, params) {
      const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`;
      try {
        const { status, json } = await requestJson(
          url,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfg.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: params.to.replace(/^\+/, ''),
              type: 'text',
              text: { body: params.body.slice(0, 4096) },
            }),
          },
          cfg.accessToken,
        );
        if (status >= 200 && status < 300) {
          const msgs = json.messages as Array<{ id?: string }> | undefined;
          return { outcome: 'accepted', remoteId: String(msgs?.[0]?.id ?? 'wa-accepted').slice(0, 200) };
        }
        const errObj = (json.error ?? {}) as { code?: unknown; message?: unknown };
        const code = String(errObj.code ?? status);
        const msg = sanitizeErrorMessage(errObj.message ?? `Meta HTTP ${status}`, [cfg.accessToken]);
        const cls = classifyMetaError(status, code, msg);
        return { outcome: cls.outcome, code, error: msg, restrictScope: cls.restrictScope };
      } catch (err) {
        return {
          outcome: 'uncertain',
          code: 'TIMEOUT',
          error: sanitizeErrorMessage(err, [cfg.accessToken]),
          restrictScope: null,
        };
      }
    },
  };
}

export class WhatsAppRouter {
  private cfg: Config;
  readonly profiles = new Map<string, WaNumberProfile>();
  readonly globalDailyCap: number;
  readonly minLeadScore: number;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.globalDailyCap = cfg.num('DAILY_SEND_CAP', DEFAULT_GLOBAL_DAILY_CAP, 1, 500);
    this.minLeadScore = cfg.num('WA_MIN_LEAD_SCORE', DEFAULT_WA_MIN_LEAD_SCORE, 0, 100);
    this.loadProfiles();
  }

  private loadProfiles(): void {
    const raw = this.cfg.get('WA_PROFILES_JSON');
    if (raw) {
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list) || list.length > MAX_WA_NUMBERS) {
        throw new Error(`WA_PROFILES_JSON must be an array of at most ${MAX_WA_NUMBERS} profiles`);
      }
      for (const item of list) {
        const p = item as Partial<WaNumberProfile>;
        const id = String(p.id ?? '').trim();
        const prefix = String(p.prefix ?? '').trim();
        if (!/^[a-z][a-z0-9_-]{0,30}$/.test(id) || this.profiles.has(id)) {
          throw new Error(`Invalid or duplicate WhatsApp profile id: ${id}`);
        }
        if (prefix && !/^[A-Z][A-Z0-9_]{0,30}$/.test(prefix)) {
          throw new Error(`Invalid env prefix for WhatsApp profile ${id}`);
        }
        const purpose = String(p.purpose ?? '').trim();
        if (!purpose) throw new Error(`WhatsApp profile ${id} requires a purpose`);
        const categories = Array.isArray(p.categories)
          ? p.categories.map((c) => String(c).trim().toLowerCase()).filter((c) => c && !c.includes('*'))
          : [];
        const dailyCap = Math.max(1, Math.min(this.globalDailyCap, Number(p.dailyCap ?? this.globalDailyCap)));
        this.profiles.set(id, {
          id,
          prefix,
          purpose,
          categories,
          dailyCap,
          wabaId: String(p.wabaId ?? '').trim(),
          approvedTemplate: String(p.approvedTemplate ?? '').trim(),
          templateLanguage: String(p.templateLanguage ?? 'en_US').trim() || 'en_US',
        });
      }
      return;
    }

    // Fallback single primary WhatsApp profile from base WA_* env vars.
    this.profiles.set('primary', {
      id: 'primary',
      prefix: '',
      purpose: 'Primary opted-in WhatsApp business outreach',
      categories: [],
      dailyCap: this.cfg.num('WA_DAILY_CAP', this.globalDailyCap, 1, 500),
      wabaId: this.cfg.get('WA_WABA_ID'),
      approvedTemplate: this.cfg.get('WA_TEMPLATE_NAME'),
      templateLanguage: this.cfg.get('WA_TEMPLATE_LANGUAGE', 'en_US'),
    });
  }

  private envKey(profile: WaNumberProfile, key: string): string {
    return profile.prefix ? `${profile.prefix}_${key}` : key;
  }

  resolveProfile(id: string): ResolvedWaConfig {
    const profile = this.profiles.get(id);
    if (!profile) throw new Error(`Unknown WhatsApp profile: ${id}`);

    const accessToken = this.cfg.get(this.envKey(profile, 'WA_ACCESS_TOKEN'));
    const rawPhoneId = this.cfg.get(this.envKey(profile, 'WA_PHONE_NUMBER_ID'));
    const rawWabaId = profile.wabaId || this.cfg.get(this.envKey(profile, 'WA_WABA_ID'));
    const apiVersion = validateApiVersion(this.cfg.get(this.envKey(profile, 'WA_API_VERSION'), DEFAULT_WA_API_VERSION));
    const approvedTemplate = profile.approvedTemplate || this.cfg.get(this.envKey(profile, 'WA_TEMPLATE_NAME'));
    const templateLanguage = profile.templateLanguage || this.cfg.get(this.envKey(profile, 'WA_TEMPLATE_LANGUAGE'), 'en_US');

    if (!accessToken || !rawPhoneId) {
      throw new Error(`Incomplete server-side WhatsApp credentials for profile ${id}`);
    }
    const phoneNumberId = validateNumericId(rawPhoneId, 'WA_PHONE_NUMBER_ID');
    const wabaId = rawWabaId ? validateNumericId(rawWabaId, 'WA_WABA_ID') : `waba_${phoneNumberId}`;
    const wabaDailyCap = this.cfg.num('WA_WABA_DAILY_CAP', this.globalDailyCap, 1, 500);

    return {
      id: profile.id,
      purpose: profile.purpose,
      accessToken,
      phoneNumberId,
      wabaId,
      apiVersion,
      dailyCap: profile.dailyCap,
      wabaDailyCap,
      approvedTemplate,
      templateLanguage,
    };
  }

  assign(db: DB, leadId: number, profileId: string): void {
    const profile = this.profiles.get(profileId);
    if (!profile) throw new Error(`Unknown WhatsApp profile: ${profileId}`);
    const lead = db.getLead(leadId);
    if (!lead || lead.demo || lead.suppression) throw new Error('Lead unavailable');
    const attempted = db.messages.find(
      (m) =>
        m.lead_id === leadId &&
        m.channel === 'whatsapp' &&
        ['sending', 'sent', 'failed', 'uncertain'].includes(m.status),
    );
    if (attempted && attempted.sender_profile !== profileId) {
      throw new Error('WhatsApp number locked after delivery attempt; no switching numbers');
    }
    db.routes.set(`${leadId}:whatsapp`, profileId);
    db.audit('wa_route', `whatsapp: ${profileId} (${profile.purpose})`, leadId);
  }

  resolveForLead(db: DB, leadId: number): ResolvedWaConfig {
    const assigned = db.routes.get(`${leadId}:whatsapp`);
    if (assigned) return this.resolveProfile(assigned);
    const lead = db.getLead(leadId);
    const category = (lead?.category ?? '').trim().toLowerCase();
    if (category) {
      const matches = [...this.profiles.values()].filter((p) => p.categories.includes(category));
      if (matches.length === 1) {
        const chosen = matches[0].id;
        db.routes.set(`${leadId}:whatsapp`, chosen);
        return this.resolveProfile(chosen);
      }
      if (matches.length > 1) {
        throw new Error(`Ambiguous WhatsApp profile route for category "${category}"`);
      }
    }
    if (this.profiles.has('primary')) return this.resolveProfile('primary');
    throw new Error('No authorized WhatsApp number profile assigned for lead');
  }

  isWithinCustomerWindow(db: DB, leadId: number, nowMs = Date.now()): boolean {
    let latestMs = db.waInboundAt.get(leadId) ?? 0;
    for (const r of db.replies) {
      if (r.lead_id === leadId && r.channel === 'whatsapp') {
        const parsed = Date.parse(r.created_at);
        if (Number.isFinite(parsed) && parsed > latestMs) latestMs = parsed;
      }
    }
    if (!latestMs) return false;
    const age = nowMs - latestMs;
    return age >= 0 && age < CUSTOMER_WINDOW_MS;
  }

  checkQuota(
    db: DB,
    resolved: ResolvedWaConfig,
    day = nowIso().slice(0, 10),
  ): { allowed: boolean; pauseScope?: string; reason?: string } {
    for (const scope of ['global', 'wa:global', `wa:waba:${resolved.wabaId}`, `wa:number:${resolved.id}`]) {
      const paused = db.pausedQueues.get(scope);
      if (paused) return { allowed: false, pauseScope: scope, reason: `Paused (${paused.reason})` };
    }
    const globalUsed = db.quotaCounts.global.get(day) ?? 0;
    if (globalUsed >= this.globalDailyCap) {
      return { allowed: false, pauseScope: 'global', reason: `Global daily quota reached (${globalUsed}/${this.globalDailyCap})` };
    }
    const wabaUsed = db.waQuota.waba.get(`${day}:${resolved.wabaId}`) ?? 0;
    if (wabaUsed >= resolved.wabaDailyCap) {
      return {
        allowed: false,
        pauseScope: `wa:waba:${resolved.wabaId}`,
        reason: `WABA ${resolved.wabaId} daily quota reached (${wabaUsed}/${resolved.wabaDailyCap})`,
      };
    }
    const numUsed = db.waQuota.number.get(`${day}:${resolved.id}`) ?? 0;
    if (numUsed >= resolved.dailyCap) {
      return {
        allowed: false,
        pauseScope: `wa:number:${resolved.id}`,
        reason: `WhatsApp number ${resolved.id} daily quota reached (${numUsed}/${resolved.dailyCap})`,
      };
    }
    return { allowed: true };
  }

  recordAttempt(db: DB, resolved: ResolvedWaConfig, day = nowIso().slice(0, 10), nowMs = Date.now()): void {
    db.quotaCounts.global.set(day, (db.quotaCounts.global.get(day) ?? 0) + 1);
    const nk = `${day}:${resolved.id}`;
    const wk = `${day}:${resolved.wabaId}`;
    db.waQuota.number.set(nk, (db.waQuota.number.get(nk) ?? 0) + 1);
    db.waQuota.waba.set(wk, (db.waQuota.waba.get(wk) ?? 0) + 1);
    db.lastSentAt.set('global', nowMs);
    db.lastSentAt.set(`wa:${resolved.id}`, nowMs);
  }

  pauseScope(db: DB, scope: string, reason: string): void {
    if (!db.pausedQueues.has(scope)) {
      db.pausedQueues.set(scope, { reason: sanitizeErrorMessage(reason), paused_at: nowIso() });
      db.audit('wa_queue_paused', `${scope}: ${sanitizeErrorMessage(reason)}`);
    }
  }

  resumeScope(db: DB, scope: string): boolean {
    const ok = db.pausedQueues.delete(scope);
    if (ok) db.audit('wa_queue_resumed', scope);
    return ok;
  }

  async verifyProfile(db: DB, id: string, transport: WhatsAppTransport = createMetaWhatsAppTransport()) {
    const resolved = this.resolveProfile(id);
    const result = await transport.verify(resolved);
    db.waProfileStatus.set(id, {
      ok: result.ok,
      displayPhoneNumber: result.displayPhoneNumber,
      verifiedName: result.verifiedName,
      qualityRating: result.qualityRating,
      messagingLimitTier: result.messagingLimitTier,
      checkedAt: nowIso(),
      error: result.error,
    });
    if (result.qualityRating && /red|flagged/i.test(result.qualityRating)) {
      this.pauseScope(db, `wa:number:${id}`, `Meta quality rating restriction (${result.qualityRating})`);
    }
    return {
      id: resolved.id,
      wabaId: resolved.wabaId,
      apiVersion: resolved.apiVersion,
      approvedTemplate: resolved.approvedTemplate,
      ...result,
    };
  }

  status(db: DB, day = nowIso().slice(0, 10)) {
    const waMsgs = db.messages.filter((m) => m.channel === 'whatsapp');
    const deliveryMetrics = {
      sent: waMsgs.filter((m) => m.status === 'sent').length,
      delivered: waMsgs.filter((m) => m.wa_delivery_status === 'delivered' || m.wa_delivery_status === 'read').length,
      read: waMsgs.filter((m) => m.wa_delivery_status === 'read').length,
      failed: waMsgs.filter((m) => m.status === 'failed' || m.wa_delivery_status === 'failed').length,
      uncertain: waMsgs.filter((m) => m.status === 'uncertain').length,
    };
    const pausedQueues = Object.fromEntries(
      [...db.pausedQueues.entries()].filter(([k]) => k === 'global' || k.startsWith('wa:')),
    );
    return {
      enabled: this.cfg.yes('WHATSAPP_ENABLED'),
      webhookConfigured: Boolean(this.cfg.get('WA_APP_SECRET') && this.cfg.get('WA_WEBHOOK_VERIFY_TOKEN')),
      globalDailyCap: this.globalDailyCap,
      globalUsed: db.quotaCounts.global.get(day) ?? 0,
      minLeadScore: this.minLeadScore,
      pausedQueues,
      deliveryMetrics,
      profiles: [...this.profiles.values()].map((p) => {
        let configured = false;
        let wabaId = p.wabaId;
        let apiVersion = DEFAULT_WA_API_VERSION;
        let approvedTemplate = p.approvedTemplate;
        try {
          const r = this.resolveProfile(p.id);
          configured = true;
          wabaId = r.wabaId;
          apiVersion = r.apiVersion;
          approvedTemplate = r.approvedTemplate;
        } catch {
          configured = false;
        }
        const cached = db.waProfileStatus.get(p.id) ?? null;
        return {
          id: p.id,
          purpose: p.purpose,
          categories: p.categories,
          dailyCap: p.dailyCap,
          usedToday: db.waQuota.number.get(`${day}:${p.id}`) ?? 0,
          wabaId,
          wabaUsedToday: wabaId ? db.waQuota.waba.get(`${day}:${wabaId}`) ?? 0 : 0,
          apiVersion,
          approvedTemplate,
          configured,
          verification: cached,
        };
      }),
    };
  }
}

/** Verify Meta webhook GET subscription challenge using timing-safe comparison. */
export function verifyWebhookChallenge(
  query: Record<string, unknown>,
  expectedVerifyToken: string,
): { ok: boolean; challenge?: string; error?: string } {
  if (!expectedVerifyToken) return { ok: false, error: 'Webhook verify token not configured' };
  const mode = String(query['hub.mode'] ?? '');
  const token = String(query['hub.verify_token'] ?? '');
  const challenge = String(query['hub.challenge'] ?? '');
  if (mode !== 'subscribe' || !token || !challenge) {
    return { ok: false, error: 'Invalid webhook challenge request' };
  }
  const a = crypto.createHash('sha256').update(token).digest();
  const b = crypto.createHash('sha256').update(expectedVerifyToken).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Webhook verify token mismatch' };
  }
  return { ok: true, challenge };
}

/** Fail-closed X-Hub-Signature-256 HMAC-SHA256 validation against raw webhook bytes. */
export function validateWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!appSecret || !rawBody || !signatureHeader) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice(7).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;
  const expectedHex = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(providedHex, 'hex'), Buffer.from(expectedHex, 'hex'));
}

const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

function rememberEvent(db: DB, eventKey: string): boolean {
  if (db.waProcessedEvents.includes(eventKey)) return false;
  db.waProcessedEvents.push(eventKey);
  if (db.waProcessedEvents.length > MAX_PROCESSED_EVENTS) {
    db.waProcessedEvents.splice(0, db.waProcessedEvents.length - MAX_PROCESSED_EVENTS);
  }
  return true;
}

/**
 * Process official Meta WhatsApp Cloud API webhook payload:
 * - Incoming messages (records reply, updates 24h window timestamp, handles STOP opt-out).
 * - Delivery statuses (sent, delivered, read, failed; pauses affected queues on restrictions).
 * - Strictly deduplicated to prevent replay processing.
 */
export function processWebhookPayload(
  db: DB,
  cfg: Config,
  payload: unknown,
  opts: { nowMs?: number } = {},
): { inbound: number; statuses: number; duplicates: number } {
  const result = { inbound: 0, statuses: 0, duplicates: 0 };
  if (!payload || typeof payload !== 'object') return result;
  const entries = (payload as { entry?: unknown[] }).entry;
  if (!Array.isArray(entries)) return result;
  const router = new WhatsAppRouter(cfg);
  const nowMs = opts.nowMs ?? Date.now();

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const val = (change as { value?: Record<string, unknown> })?.value;
      if (!val || typeof val !== 'object') continue;

      // 1. Incoming messages
      const messages = val.messages;
      if (Array.isArray(messages)) {
        for (const msg of messages) {
          const m = msg as {
            id?: string;
            from?: string;
            timestamp?: string;
            type?: string;
            text?: { body?: string };
            button?: { text?: string };
          };
          const eventId = String(m.id ?? '').trim();
          if (!eventId) continue;
          if (!rememberEvent(db, `msg:${eventId}`)) {
            result.duplicates += 1;
            continue;
          }
          const phone = normalizedPhone(`+${String(m.from ?? '').replace(/[^\d]/g, '')}`);
          if (!phone) continue;
          const lead = db.leads.find((l) => l.demo === 0 && l.phone === phone);
          if (!lead) {
            db.audit('wa_inbound_unmatched', `Unmatched inbound message id=${eventId.slice(0, 40)}`);
            continue;
          }
          const body = String(m.text?.body ?? m.button?.text ?? `[${m.type ?? 'message'}]`).slice(0, 2000);
          const msgMs = m.timestamp && /^\d+$/.test(m.timestamp) ? Number(m.timestamp) * 1000 : nowMs;
          db.waInboundAt.set(lead.id, Math.max(db.waInboundAt.get(lead.id) ?? 0, msgMs));
          recordReply(db, cfg, lead.id, 'whatsapp', body, `wa:${eventId}`);
          result.inbound += 1;
        }
      }

      // 2. Delivery status events (sent, delivered, read, failed)
      const statuses = val.statuses;
      if (Array.isArray(statuses)) {
        for (const st of statuses) {
          const s = st as {
            id?: string;
            status?: string;
            timestamp?: string;
            errors?: Array<{ code?: unknown; title?: string; message?: string }>;
          };
          const wamid = String(s.id ?? '').trim();
          const statusName = String(s.status ?? '').toLowerCase();
          if (!wamid || !['sent', 'delivered', 'read', 'failed'].includes(statusName)) continue;
          const eventKey = `st:${wamid}:${statusName}:${String(s.timestamp ?? '')}`;
          if (!rememberEvent(db, eventKey)) {
            result.duplicates += 1;
            continue;
          }
          const msg = db.messages.find((x) => x.channel === 'whatsapp' && x.remote_id === wamid);
          if (msg) {
            const curRank = msg.wa_delivery_status ? STATUS_RANK[msg.wa_delivery_status] ?? 0 : 0;
            const nextRank = STATUS_RANK[statusName] ?? 0;
            if (nextRank >= curRank) {
              msg.wa_delivery_status = statusName as 'sent' | 'delivered' | 'read' | 'failed';
              msg.wa_status_at = nowIso();
            }
            if (statusName === 'failed') {
              msg.status = 'failed';
              const err0 = s.errors?.[0];
              const code = String(err0?.code ?? 'META_FAIL');
              const detail = sanitizeErrorMessage(err0?.title ?? err0?.message ?? 'WhatsApp delivery failed');
              msg.error = `${code}: ${detail}`.slice(0, 200);
              const cls = classifyMetaError(400, code, detail);
              if (cls.restrictScope === 'number') {
                router.pauseScope(db, `wa:number:${msg.sender_profile}`, msg.error);
              } else if (cls.restrictScope === 'waba') {
                const profile = router.profiles.get(msg.sender_profile);
                if (profile?.wabaId) router.pauseScope(db, `wa:waba:${profile.wabaId}`, msg.error);
              }
            }
          }
          result.statuses += 1;
        }
      }
    }
  }
  return result;
}
