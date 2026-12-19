/**
 * Phase 06 — Pure, paginated query & overview builders for the control dashboard.
 * Computes strictly real backend data; never fabricates metrics or exposes secrets.
 */
import type { Config } from './config.js';
import { type DB, type Lead, nowIso } from './db.js';
import { Model } from './llm.js';
import { selectInitialChannel } from './messaging.js';
import { assess, recommendServiceInfo } from './qualification.js';
import { computeMetrics } from './report.js';
import { SmtpRouter } from './router.js';
import type { BackgroundWorker } from './worker.js';

export function recommendService(lead: Lead): string {
  return lead.recommended_service || recommendServiceInfo(lead).label;
}

function deriveConsentStatus(db: DB, lead: Lead): 'authorized' | 'contactable_no_consent' | 'no_contact' | 'suppressed' {
  if (lead.suppression === 1 || (lead.email && db.suppression.has(lead.email))) return 'suppressed';
  if (lead.email && lead.consent_email) return 'authorized';
  if (lead.email || lead.phone) return 'contactable_no_consent';
  return 'no_contact';
}

function clampPage(raw: unknown, fallback = 1, max = 10_000): number {
  const n = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
}

export function buildOverview(db: DB, cfg: Config, worker: BackgroundWorker) {
  const metrics = computeMetrics(db, cfg);
  const router = new SmtpRouter(cfg);
  const model = new Model(cfg, { db });
  const day = nowIso().slice(0, 10);
  const globalUsed = db.quotaCounts.global.get(day) ?? 0;
  const globalCap = router.globalDailyCap;
  const realLeadIds = new Set(db.leads.filter((l) => l.demo === 0).map((l) => l.id));
  const realLeads = db.leads.filter((l) => l.demo === 0);
  const highQualityLeads = realLeads.filter((l) => l.score >= 80 && l.suppression === 0).length;
  const whatsappMessages = db.messages.filter((m) => m.channel === 'whatsapp' && realLeadIds.has(m.lead_id)).length;
  const repliesReceived = db.replies.filter((r) => realLeadIds.has(r.lead_id)).length;
  const contactedLeads = realLeads.filter((l) =>
    db.messages.some((m) => m.lead_id === l.id && m.status === 'sent'),
  ).length;
  const repliedLeadIds = new Set(db.replies.filter((r) => realLeadIds.has(r.lead_id)).map((r) => r.lead_id));
  const interestedLeads = realLeads.filter((l) => l.stage === 'interested' && l.suppression === 0).length;
  const meetingBooked = realLeads.filter((l) => l.stage === 'meeting_booked').length;
  const closedWon = realLeads.filter((l) => l.stage === 'closed_won').length;
  const pendingOperatorActions =
    db.replies.filter((r) => realLeadIds.has(r.lead_id) && r.needs_operator).length +
    db.messages.filter(
      (m) => realLeadIds.has(m.lead_id) && m.kind === 'response' && m.status === 'draft' && m.approved === 0,
    ).length;
  const replyRatePct = contactedLeads > 0 ? Math.round((repliedLeadIds.size / contactedLeads) * 100) : 0;
  const conversionRatePct = contactedLeads > 0 ? Math.round(((meetingBooked + closedWon) / contactedLeads) * 100) : 0;
  const workerStatus = worker.getStatus();
  const waEnabled = cfg.yes('WHATSAPP_ENABLED');
  const liveSend = cfg.yes('LIVE_SEND');
  const autoSend = cfg.yes('AUTO_SEND');
  const campaignApproved = cfg.yes('CAMPAIGN_APPROVED');

  return {
    timestamp: nowIso(),
    worker: {
      instanceId: workerStatus.instanceId,
      state: workerStatus.state,
      uptimeSeconds: workerStatus.uptimeSeconds,
      lastActivityAt: workerStatus.lastActivityAt,
      inFlightTask: workerStatus.inFlightTask,
      nextScheduledAction: workerStatus.nextScheduledAction,
      lastError: workerStatus.lastError,
      recentLogs: workerStatus.logs.slice(-12),
    },
    counts: {
      discoveredLeads: metrics.discovered_leads,
      qualifiedLeads: metrics.qualified_leads,
      highQualityLeads,
      contactableLeads: metrics.contactable_leads,
      authorizedContacts: metrics.authorized_leads,
      emailsAccepted: metrics.sent_accepted,
      whatsappMessages,
      repliesReceived,
      failedSends: metrics.failed_sends,
      bouncedSends: metrics.bounced_sends,
      uncertainSends: metrics.uncertain_sends,
      pendingDrafts: metrics.pending_drafts,
      pendingOperatorActions,
      interestedLeads,
      optedOut: metrics.opted_out,
      demoRecords: metrics.demo_records,
    },
    conversionMetrics: {
      contacted: contactedLeads,
      replied: repliedLeadIds.size,
      interested: interestedLeads,
      meetingBooked,
      closedWon,
      replyRatePct,
      conversionRatePct,
    },
    quota: {
      day,
      globalUsed,
      globalDailyCap: globalCap,
      utilizationPct: globalCap > 0 ? Math.min(100, Math.round((globalUsed / globalCap) * 100)) : 0,
      sendIntervalSeconds: router.sendIntervalSeconds,
      pausedQueues: Object.fromEntries(db.pausedQueues),
    },
    integrations: {
      whatsappEnabled: waEnabled,
      imapAvailable: false,
      aiCredentialsConfigured: model.hasCredentials(),
      aiProvider: cfg.get('LLM_PROVIDER', 'gemini').toLowerCase() === 'rules' ? 'rules' : 'gemini',
      aiModel: cfg.get('GEMINI_MODEL', 'gemini-2.5-flash'),
      groqFallbackEnabled: cfg.yes('GROQ_FALLBACK_ENABLED'),
      liveSend,
      autoSend,
      campaignApproved,
      dryRunMode: !(liveSend && autoSend && campaignApproved),
    },
  };
}

export function queryLeads(
  db: DB,
  cfg: Config,
  params: {
    q?: string;
    stage?: string;
    consent?: string;
    suppression?: string;
    page?: unknown;
    pageSize?: unknown;
  },
) {
  const q = String(params.q ?? '').trim().toLowerCase();
  const stage = String(params.stage ?? '').trim().toLowerCase();
  const consent = String(params.consent ?? '').trim().toLowerCase();
  const suppression = String(params.suppression ?? '').trim().toLowerCase();
  const pageSize = Math.min(50, Math.max(1, clampPage(params.pageSize, 20, 50)));

  const dupLeadIds = new Set(
    db.events.filter((e) => e.kind === 'dedup_email' && e.lead_id !== null).map((e) => e.lead_id!),
  );

  let filtered = db.leads.map((l) => {
    const consentStatus = deriveConsentStatus(db, l);
    const msgs = db.messages.filter((m) => m.lead_id === l.id);
    const replies = db.replies.filter((r) => r.lead_id === l.id);
    const lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
    const assignedChannel = selectInitialChannel(db, cfg, l);
    const channelLocked =
      db.routes.has(`${l.id}:initial_channel`) ||
      msgs.some((m) => ['sending', 'sent', 'failed', 'bounced', 'uncertain'].includes(m.status));
    const recInfo = recommendServiceInfo(l);
    const breakdown = l.score_breakdown ?? assess(l).breakdown;
    const channelsUsed = Array.from(
      new Set([...msgs.map((m) => m.channel), ...replies.map((r) => r.channel)]),
    );
    return {
      id: l.id,
      company: l.company,
      category: l.category,
      city: l.city,
      website: l.website,
      source_url: l.source_url,
      signal: l.signal,
      evidence: l.evidence,
      email: l.email,
      phone: l.phone,
      email_source_url: l.email_source_url ?? '',
      email_evidence: l.email_evidence ?? '',
      demo: l.demo,
      score: l.score,
      scoreBreakdown: breakdown,
      isHighQuality: l.score >= 80 && l.suppression === 0,
      stage: l.stage,
      reason: l.reason,
      suppression: l.suppression,
      consentStatus,
      consent_email: Boolean(l.consent_email),
      consent_wa: Boolean(l.consent_wa),
      recommendedService: l.recommended_service || recInfo.label,
      serviceCategory: recInfo.category,
      assignedChannel,
      channelLocked,
      assignedSender:
        db.routes.get(`${l.id}:${assignedChannel}`) ?? lastMsg?.sender_profile ?? 'unassigned',
      duplicateFlag: dupLeadIds.has(l.id),
      insight: db.insights.get(l.id)?.notes ?? '',
      audit: db.websiteAudits.get(l.id)?.observation ?? '',
      contactHistory: {
        messages: msgs.length,
        replies: replies.length,
        lastStatus: lastMsg?.status ?? 'none',
        lastSentAt: lastMsg?.sent_at ?? null,
        channels: channelsUsed,
      },
      updated_at: l.updated_at,
    };
  });

  if (q) {
    filtered = filtered.filter((l) =>
      `${l.company} ${l.category} ${l.city} ${l.email} ${l.website} ${l.reason}`.toLowerCase().includes(q),
    );
  }
  if (stage && stage !== 'all') {
    if (stage === 'high_quality' || stage === 'high_priority') filtered = filtered.filter((l) => l.isHighQuality);
    else filtered = filtered.filter((l) => l.stage === stage);
  }
  if (consent && consent !== 'all') {
    filtered = filtered.filter((l) => l.consentStatus === consent);
  }
  if (suppression === 'suppressed') {
    filtered = filtered.filter((l) => l.suppression === 1);
  } else if (suppression === 'active') {
    filtered = filtered.filter((l) => l.suppression === 0);
  }

  filtered.sort((a, b) => a.demo - b.demo || b.score - a.score || a.id - b.id);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, clampPage(params.page, 1));
  const start = (page - 1) * pageSize;

  return {
    page,
    pageSize,
    total,
    totalPages,
    items: filtered.slice(start, start + pageSize),
  };
}

export function queryMessages(
  db: DB,
  params: { status?: string; channel?: string; page?: unknown; pageSize?: unknown },
) {
  const status = String(params.status ?? '').trim().toLowerCase();
  const channel = String(params.channel ?? '').trim().toLowerCase();
  const pageSize = Math.min(50, Math.max(1, clampPage(params.pageSize, 20, 50)));

  let list = [...db.messages].sort((a, b) => b.id - a.id);
  if (status && status !== 'all') list = list.filter((m) => m.status === status);
  if (channel && channel !== 'all') list = list.filter((m) => m.channel === channel);

  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, clampPage(params.page, 1));
  const start = (page - 1) * pageSize;

  return {
    page,
    pageSize,
    total,
    totalPages,
    items: list.slice(start, start + pageSize).map((m) => {
      const lead = db.getLead(m.lead_id);
      return {
        ...m,
        company: lead?.company ?? '',
        city: lead?.city ?? '',
        demo: lead?.demo ?? 0,
      };
    }),
  };
}

export function queryConversations(db: DB, params: { page?: unknown; pageSize?: unknown }) {
  const pageSize = Math.min(50, Math.max(1, clampPage(params.pageSize, 20, 50)));
  const sorted = [...db.replies].sort((a, b) => b.id - a.id);
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, clampPage(params.page, 1));
  const start = (page - 1) * pageSize;

  return {
    page,
    pageSize,
    total,
    totalPages,
    imapAvailable: false,
    items: sorted.slice(start, start + pageSize).map((r) => {
      const lead = db.getLead(r.lead_id);
      const pendingDraft = db.messages.find(
        (m) => m.lead_id === r.lead_id && m.kind === 'response' && m.status === 'draft' && m.approved === 0,
      );
      const status =
        lead?.suppression === 1
          ? 'suppressed'
          : r.needs_operator
            ? 'escalated'
            : pendingDraft
              ? 'draft_pending'
              : 'reviewed';
      return {
        id: r.id,
        lead_id: r.lead_id,
        company: lead?.company ?? '',
        city: lead?.city ?? '',
        stage: lead?.stage ?? '',
        channel: r.channel,
        intent: r.intent,
        body: r.body,
        needs_operator: Boolean(r.needs_operator),
        escalation_reason: r.escalation_reason ?? '',
        pending_draft_id: pendingDraft?.id ?? null,
        status,
        created_at: r.created_at,
      };
    }),
  };
}

export function queryLogs(
  db: DB,
  worker: BackgroundWorker,
  params: { kind?: string; page?: unknown; pageSize?: unknown },
) {
  const kind = String(params.kind ?? '').trim().toLowerCase();
  const pageSize = Math.min(100, Math.max(1, clampPage(params.pageSize, 40, 100)));

  const combined = [
    ...worker.logs.map((l) => ({
      ts: l.ts,
      source: 'worker' as const,
      kind: `${l.level}:${l.task}`,
      lead_id: null as number | null,
      detail: l.message,
    })),
    ...db.events.map((e) => ({
      ts: e.ts,
      source: 'audit' as const,
      kind: e.kind,
      lead_id: e.lead_id,
      detail: e.detail,
    })),
  ].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));

  const filtered = kind && kind !== 'all' ? combined.filter((e) => e.kind.toLowerCase().includes(kind)) : combined;
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, clampPage(params.page, 1));
  const start = (page - 1) * pageSize;

  return {
    page,
    pageSize,
    total,
    totalPages,
    items: filtered.slice(start, start + pageSize),
  };
}
