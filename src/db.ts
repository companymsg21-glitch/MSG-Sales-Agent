/**
 * In-memory CRM store ported from saathi/db.py (SQLite replaced with in-memory maps/arrays
 * per AI Studio Node.js runtime constraints). Keeps demo and real databases isolated.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AdminAuthRecord } from './auth.js';
import type { OperationalSettings } from './settings.js';
import { isSqlitePath, SqliteStore } from './sqliteStore.js';

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

export function clean(value: unknown, maxLen = 500): string {
  return String(value ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .slice(0, maxLen);
}

export function normalizedPhone(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw.startsWith('+')) return '';
  const digits = raw.replace(/[^\d]/g, '');
  return digits.length >= 8 && digits.length <= 15 ? '+' + digits : '';
}

export function emailOk(s: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s || '');
}

export type Channel = 'email' | 'whatsapp' | 'manual';
export type MessageStatus =
  | 'draft'
  | 'approved'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'bounced'
  | 'uncertain'
  | 'cancelled';
export type MessageKind = 'intro' | 'followup' | 'response';

export interface Lead {
  id: number;
  fingerprint: string;
  company: string;
  city: string;
  category: string;
  website: string;
  source_url: string;
  signal: string;
  evidence: string;
  email: string;
  phone: string;
  demo: number;
  score: number;
  stage: string;
  reason: string;
  consent_email: string;
  consent_wa: string;
  suppression: number;
  budget: number;
  authority: number;
  need: number;
  timeline: number;
  created_at: string;
  updated_at: string;
  email_source_url?: string;
  email_evidence?: string;
  score_breakdown?: {
    serviceMatch: number;
    businessNeed: number;
    purchaseIntent: number;
    businessRelevance: number;
    contactQuality: number;
    reasons: string[];
    evidence: string[];
  };
  recommended_service?: string;
}

export interface Message {
  id: number;
  lead_id: number;
  channel: Channel;
  kind: MessageKind;
  subject: string;
  body: string;
  status: MessageStatus;
  approved: number;
  mode: 'template' | 'manual';
  sender_profile: string;
  created_at: string;
  sent_at: string | null;
  remote_id: string;
  error: string;
  revision?: number;
  source_provider?: string;
  wa_delivery_status?: 'sent' | 'delivered' | 'read' | 'failed';
  wa_status_at?: string;
}

export interface MessageHistoryEntry {
  message_id: number;
  lead_id: number;
  revision: number;
  body: string;
  mode: 'template' | 'manual';
  source_provider: string;
  replaced_at: string;
  reason: string;
}

export interface AiCacheEntry {
  key: string;
  task: 'research' | 'draft';
  provider: string;
  model: string;
  content: string;
  subject?: string;
  created_at: string;
}

export interface LlmTaskMetrics {
  calls: number;
  failures: number;
  cacheHits: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reportedTokenCalls: number;
  estimatedCostUsd: number;
}

export function emptyTaskMetrics(): LlmTaskMetrics {
  return {
    calls: 0,
    failures: 0,
    cacheHits: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    reportedTokenCalls: 0,
    estimatedCostUsd: 0,
  };
}

export interface DiscoveryCacheEntry {
  key: string;
  rows: LeadInput[];
  created_at: string;
  expires_at: number;
}

export interface EnrichmentCacheEntry {
  url: string;
  email: string;
  evidence: string;
  created_at: string;
  expires_at: number;
}

export interface ReplyRecord {
  id: number;
  lead_id: number;
  channel: Channel;
  external_id: string;
  body: string;
  intent: string;
  created_at: string;
  needs_operator?: boolean;
  escalation_reason?: string;
}

export interface EventRecord {
  id: number;
  lead_id: number | null;
  kind: string;
  detail: string;
  ts: string;
}

export interface RunRecord {
  id: number;
  ts: string;
  discovered: number;
  qualified: number;
  drafted: number;
  sent: number;
  errors: number;
  duration_ms: number;
}

export interface LeadInput {
  company?: string;
  city?: string;
  category?: string;
  website?: string;
  source_url?: string;
  signal?: string;
  evidence?: string;
  email?: string;
  phone?: string;
  consent_email_proof?: string;
  consent_wa_proof?: string;
  email_source_url?: string;
  email_evidence?: string;
}

export class DB {
  leads: Lead[] = [];
  messages: Message[] = [];
  routes = new Map<string, string>(); // `${leadId}:${channel}` -> profileId
  replies: ReplyRecord[] = [];
  events: EventRecord[] = [];
  websiteAudits = new Map<number, { observation: string; created_at: string }>();
  insights = new Map<number, { notes: string; created_at: string }>();
  aiCache = new Map<string, AiCacheEntry>();
  discoveryCache = new Map<string, DiscoveryCacheEntry>();
  enrichmentCache = new Map<string, EnrichmentCacheEntry>();
  messageHistory: MessageHistoryEntry[] = [];
  runs: RunRecord[] = [];
  suppression = new Map<string, { reason: string; ts: string }>();

  // Phase 03: Persisted daily quota counters, last-send timestamps, and queue pause flags (no secrets).
  quotaCounts = {
    global: new Map<string, number>(), // `${day}` -> count
    provider: new Map<string, number>(), // `${day}:${provider}` -> count
    sender: new Map<string, number>(), // `${day}:${senderId}` -> count
  };
  lastSentAt = new Map<string, number>(); // `'global'` or senderId -> epoch ms
  pausedQueues = new Map<string, { reason: string; paused_at: string }>(); // scope -> pause info
  workerSnapshot: Record<string, unknown> | null = null;
  llmMetrics: { research: LlmTaskMetrics; draft: LlmTaskMetrics } = {
    research: emptyTaskMetrics(),
    draft: emptyTaskMetrics(),
  };
  adminAuth: AdminAuthRecord | null = null;
  settingsOverrides: OperationalSettings = {};
  // Phase 07: Persisted WhatsApp quotas, replay dedup IDs, 24h inbound timestamps, and cached non-secret verification status.
  waQuota = {
    number: new Map<string, number>(), // `${day}:${profileId}` -> count
    waba: new Map<string, number>(), // `${day}:${wabaId}` -> count
  };
  waProcessedEvents: string[] = [];
  waInboundAt = new Map<number, number>(); // leadId -> last inbound epoch ms
  waProfileStatus = new Map<
    string,
    {
      ok: boolean;
      displayPhoneNumber?: string;
      verifiedName?: string;
      qualityRating?: string;
      messagingLimitTier?: string;
      checkedAt: string;
      error?: string;
    }
  >();

  sqliteStore?: SqliteStore;

  private leadSeq = 1;
  private msgSeq = 1;
  private replySeq = 1;
  private eventSeq = 1;
  private runSeq = 1;

  getSequences(): Record<string, number> {
    return {
      leadSeq: this.leadSeq,
      msgSeq: this.msgSeq,
      replySeq: this.replySeq,
      eventSeq: this.eventSeq,
      runSeq: this.runSeq,
    };
  }

  applySequences(seqs: Record<string, number>): void {
    this.leadSeq = Math.max(this.leadSeq, Number(seqs.leadSeq ?? 1));
    this.msgSeq = Math.max(this.msgSeq, Number(seqs.msgSeq ?? 1));
    this.replySeq = Math.max(this.replySeq, Number(seqs.replySeq ?? 1));
    this.eventSeq = Math.max(this.eventSeq, Number(seqs.eventSeq ?? 1));
    this.runSeq = Math.max(this.runSeq, Number(seqs.runSeq ?? 1));
  }

  saveState(filePath: string): void {
    if (isSqlitePath(filePath)) {
      if (this.sqliteStore && path.resolve(this.sqliteStore.filePath) === path.resolve(filePath)) {
        this.sqliteStore.saveFromDb(this);
        return;
      }
      const tempStore = new SqliteStore(filePath);
      try {
        tempStore.saveFromDb(this);
      } finally {
        tempStore.close();
      }
      return;
    }
    this.saveJsonState(filePath);
  }

  loadState(filePath: string): boolean {
    if (isSqlitePath(filePath)) {
      if (this.sqliteStore && path.resolve(this.sqliteStore.filePath) === path.resolve(filePath)) {
        this.sqliteStore.loadIntoDb(this);
        return true;
      }
      if (!fs.existsSync(filePath)) return false;
      const tempStore = new SqliteStore(filePath);
      try {
        tempStore.loadIntoDb(this);
      } finally {
        tempStore.close();
      }
      return true;
    }
    return this.loadJsonState(filePath);
  }

  saveJsonState(filePath: string): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const snapshot = {
      version: 1,
      saved_at: nowIso(),
      sequences: {
        leadSeq: this.leadSeq,
        msgSeq: this.msgSeq,
        replySeq: this.replySeq,
        eventSeq: this.eventSeq,
        runSeq: this.runSeq,
      },
      quotaCounts: {
        global: Object.fromEntries(this.quotaCounts.global),
        provider: Object.fromEntries(this.quotaCounts.provider),
        sender: Object.fromEntries(this.quotaCounts.sender),
      },
      lastSentAt: Object.fromEntries(this.lastSentAt),
      pausedQueues: Object.fromEntries(this.pausedQueues),
      routes: Object.fromEntries(this.routes),
      suppression: Object.fromEntries(this.suppression),
      leads: this.leads,
      messages: this.messages,
      messageHistory: this.messageHistory,
      replies: this.replies,
      events: this.events.slice(-500),
      aiCache: Object.fromEntries(Array.from(this.aiCache.entries()).slice(-500)),
      llmMetrics: this.llmMetrics,
      workerSnapshot: this.workerSnapshot,
      adminAuth: this.adminAuth,
      settingsOverrides: this.settingsOverrides,
      waQuota: {
        number: Object.fromEntries(this.waQuota.number),
        waba: Object.fromEntries(this.waQuota.waba),
      },
      waProcessedEvents: this.waProcessedEvents.slice(-2000),
      waInboundAt: Object.fromEntries(this.waInboundAt),
      waProfileStatus: Object.fromEntries(this.waProfileStatus),
    };
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  }

  loadJsonState(filePath: string): boolean {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw) as Partial<{
      sequences: Record<string, number>;
      quotaCounts: {
        global?: Record<string, number>;
        provider?: Record<string, number>;
        sender?: Record<string, number>;
      };
      lastSentAt: Record<string, number>;
      pausedQueues: Record<string, { reason: string; paused_at: string }>;
      routes: Record<string, string>;
      suppression: Record<string, { reason: string; ts: string }>;
      leads: Lead[];
      messages: Message[];
      messageHistory: MessageHistoryEntry[];
      replies: ReplyRecord[];
      events: EventRecord[];
      aiCache: Record<string, AiCacheEntry>;
      llmMetrics: { research?: Partial<LlmTaskMetrics>; draft?: Partial<LlmTaskMetrics> };
      workerSnapshot: Record<string, unknown> | null;
      adminAuth: AdminAuthRecord | null;
      settingsOverrides: OperationalSettings;
      waQuota: { number?: Record<string, number>; waba?: Record<string, number> };
      waProcessedEvents: string[];
      waInboundAt: Record<string, number>;
      waProfileStatus: Record<
        string,
        {
          ok: boolean;
          displayPhoneNumber?: string;
          verifiedName?: string;
          qualityRating?: string;
          messagingLimitTier?: string;
          checkedAt: string;
          error?: string;
        }
      >;
    }>;

    if (data.sequences) {
      this.leadSeq = Math.max(this.leadSeq, Number(data.sequences.leadSeq ?? 1));
      this.msgSeq = Math.max(this.msgSeq, Number(data.sequences.msgSeq ?? 1));
      this.replySeq = Math.max(this.replySeq, Number(data.sequences.replySeq ?? 1));
      this.eventSeq = Math.max(this.eventSeq, Number(data.sequences.eventSeq ?? 1));
      this.runSeq = Math.max(this.runSeq, Number(data.sequences.runSeq ?? 1));
    }
    if (data.quotaCounts?.global) {
      this.quotaCounts.global = new Map(Object.entries(data.quotaCounts.global));
    }
    if (data.quotaCounts?.provider) {
      this.quotaCounts.provider = new Map(Object.entries(data.quotaCounts.provider));
    }
    if (data.quotaCounts?.sender) {
      this.quotaCounts.sender = new Map(Object.entries(data.quotaCounts.sender));
    }
    if (data.lastSentAt) {
      this.lastSentAt = new Map(Object.entries(data.lastSentAt));
    }
    if (data.pausedQueues) {
      this.pausedQueues = new Map(Object.entries(data.pausedQueues));
    }
    if (data.routes) {
      this.routes = new Map(Object.entries(data.routes));
    }
    if (data.suppression) {
      this.suppression = new Map(Object.entries(data.suppression));
    }
    if (Array.isArray(data.leads)) this.leads = data.leads;
    if (Array.isArray(data.messages)) this.messages = data.messages;
    if (Array.isArray(data.messageHistory)) this.messageHistory = data.messageHistory;
    if (Array.isArray(data.replies)) this.replies = data.replies;
    if (Array.isArray(data.events)) this.events = data.events;
    if (data.aiCache && typeof data.aiCache === 'object') {
      this.aiCache = new Map(Object.entries(data.aiCache));
    }
    if (data.llmMetrics && typeof data.llmMetrics === 'object') {
      this.llmMetrics = {
        research: { ...emptyTaskMetrics(), ...data.llmMetrics.research },
        draft: { ...emptyTaskMetrics(), ...data.llmMetrics.draft },
      };
    }
    if (data.workerSnapshot && typeof data.workerSnapshot === 'object') {
      this.workerSnapshot = data.workerSnapshot;
    }
    if (data.adminAuth && typeof data.adminAuth === 'object' && data.adminAuth.hash && data.adminAuth.salt) {
      this.adminAuth = data.adminAuth;
    }
    if (data.settingsOverrides && typeof data.settingsOverrides === 'object') {
      this.settingsOverrides = data.settingsOverrides;
    }
    if (data.waQuota?.number) this.waQuota.number = new Map(Object.entries(data.waQuota.number));
    if (data.waQuota?.waba) this.waQuota.waba = new Map(Object.entries(data.waQuota.waba));
    if (Array.isArray(data.waProcessedEvents)) this.waProcessedEvents = data.waProcessedEvents.slice(-2000);
    if (data.waInboundAt && typeof data.waInboundAt === 'object') {
      this.waInboundAt = new Map(Object.entries(data.waInboundAt).map(([k, v]) => [Number(k), Number(v)]));
    }
    if (data.waProfileStatus && typeof data.waProfileStatus === 'object') {
      this.waProfileStatus = new Map(Object.entries(data.waProfileStatus));
    }
    return true;
  }

  getLead(id: number): Lead | undefined {
    return this.leads.find((l) => l.id === id);
  }

  getMessage(id: number): Message | undefined {
    return this.messages.find((m) => m.id === id);
  }

  audit(kind: string, detail: string, leadId: number | null = null): void {
    this.events.push({
      id: this.eventSeq++,
      lead_id: leadId,
      kind,
      detail: clean(detail, 800),
      ts: nowIso(),
    });
  }

  add(row: LeadInput, demo = false): { id: number | null; isNew: boolean } {
    const company = clean(row.company, 160);
    if (!company) return { id: null, isNew: false };
    const city = clean(row.city, 100);
    const category = clean(row.category, 100);
    let email = clean(row.email, 254).toLowerCase();
    if (!emailOk(email)) email = '';
    let phone = normalizedPhone(row.phone);
    const website = clean(row.website, 500);
    const source_url = clean(row.source_url, 500);
    const signal = clean(row.signal, 100);
    const evidence = clean(row.evidence, 500);
    if (demo) {
      email = '';
      phone = '';
    }
    const fp = crypto
      .createHash('sha256')
      .update(`${demo ? 1 : 0}|${company.toLowerCase()}|${city.toLowerCase()}`)
      .digest('hex');

    const existingByFp = this.leads.find((l) => l.fingerprint === fp);
    const existingByEmail =
      !demo && email ? this.leads.find((l) => l.demo === 0 && l.email && l.email === email) : undefined;
    const existing = existingByFp ?? existingByEmail;
    if (existing) {
      const hadNoContact = !existing.email && !existing.phone;
      let changed = false;
      const patch: Partial<
        Record<
          'email' | 'phone' | 'website' | 'source_url' | 'signal' | 'evidence' | 'category' | 'email_source_url' | 'email_evidence',
          string
        >
      > = {
        email,
        phone,
        website,
        source_url,
        signal,
        evidence,
        category,
        email_source_url: clean(row.email_source_url, 500),
        email_evidence: clean(row.email_evidence, 500),
      };
      for (const [k, v] of Object.entries(patch) as [keyof typeof patch, string][]) {
        if (v && !existing[k]) {
          existing[k] = v;
          changed = true;
        }
      }
      if (changed) existing.updated_at = nowIso();
      if ((email || phone) && hadNoContact) {
        for (const m of this.messages) {
          if (m.lead_id === existing.id && m.channel === 'manual' && m.status === 'draft') {
            m.status = 'cancelled';
          }
        }
      }
      if (!existingByFp && existingByEmail) {
        this.audit('dedup_email', `Skipped duplicate email for ${company}`, existing.id);
      }
      return { id: existing.id, isNew: false };
    }

    const ts = nowIso();
    const lead: Lead = {
      id: this.leadSeq++,
      fingerprint: fp,
      company,
      city,
      category,
      website,
      source_url,
      signal,
      evidence,
      email,
      phone,
      demo: demo ? 1 : 0,
      score: 0,
      stage: 'discovered',
      reason: '',
      consent_email: '',
      consent_wa: '',
      suppression: 0,
      budget: 0,
      authority: 0,
      need: 0,
      timeline: 0,
      created_at: ts,
      updated_at: ts,
      email_source_url: clean(row.email_source_url, 500) || (email ? source_url : ''),
      email_evidence: clean(row.email_evidence, 500),
    };
    this.leads.push(lead);
    this.audit('discovered', source_url || 'local import', lead.id);
    return { id: lead.id, isNew: true };
  }

  insertMessage(params: {
    lead_id: number;
    channel: Channel;
    kind: MessageKind;
    subject: string;
    body: string;
    status: MessageStatus;
    approved: number;
    mode: 'template' | 'manual';
    sender_profile?: string;
  }): boolean {
    const dup = this.messages.find(
      (m) => m.lead_id === params.lead_id && m.channel === params.channel && m.kind === params.kind,
    );
    if (dup) return false;
    this.messages.push({
      id: this.msgSeq++,
      lead_id: params.lead_id,
      channel: params.channel,
      kind: params.kind,
      subject: params.subject,
      body: params.body,
      status: params.status,
      approved: params.approved,
      mode: params.mode,
      sender_profile: params.sender_profile ?? 'primary',
      created_at: nowIso(),
      sent_at: null,
      remote_id: '',
      error: '',
    });
    return true;
  }

  insertReply(lead_id: number, channel: Channel, external_id: string, body: string, intent: string): boolean {
    if (this.replies.some((r) => r.external_id === external_id)) return false;
    this.replies.push({
      id: this.replySeq++,
      lead_id,
      channel,
      external_id,
      body,
      intent,
      created_at: nowIso(),
    });
    return true;
  }

  recordRun(r: Omit<RunRecord, 'id'>): void {
    this.runs.push({ id: this.runSeq++, ...r });
  }

  consent(id: number, channel: 'email' | 'whatsapp', proof: string): void {
    if (channel !== 'email' && channel !== 'whatsapp') throw new Error('Invalid channel');
    const cleaned = clean(proof, 500);
    if (cleaned.length < 12) {
      throw new Error('Record meaningful opt-in evidence (when, how, scope)');
    }
    const lead = this.getLead(id);
    if (!lead || lead.demo || lead.suppression) throw new Error('No eligible lead');
    const contact = channel === 'email' ? lead.email : lead.phone;
    if (!contact) throw new Error('No valid contact');
    if (this.suppression.has(contact)) throw new Error('Contact is suppressed');
    const val = `${nowIso()} | ${cleaned}`;
    if (channel === 'email') lead.consent_email = val;
    else lead.consent_wa = val;
    lead.updated_at = nowIso();
    this.audit('consent_recorded', channel, id);
  }

  stop(id: number, reason = 'Opt-out'): void {
    const lead = this.getLead(id);
    if (!lead) throw new Error('Lead not found');
    const ts = nowIso();
    for (const contact of [lead.phone, lead.email]) {
      if (contact && !this.suppression.has(contact)) {
        this.suppression.set(contact, { reason, ts });
      }
    }
    lead.suppression = 1;
    lead.stage = 'opted_out';
    lead.updated_at = ts;
    for (const m of this.messages) {
      if (m.lead_id === id && (m.status === 'draft' || m.status === 'approved')) {
        m.status = 'cancelled';
      }
    }
    this.audit('opt_out', reason, id);
  }
}
