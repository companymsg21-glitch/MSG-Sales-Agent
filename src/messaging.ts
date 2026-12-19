/** Conservative contact gate ported from saathi/messaging.py (Phase 01: email-only + safe draft regen). */

import type { Config } from './config.js';
import { type Channel, type DB, type Lead, type Message, nowIso } from './db.js';
import type { Model } from './llm.js';
import { createNodemailerTransport, SmtpRouter, type SmtpTransport } from './router.js';
import { createMetaWhatsAppTransport, DEFAULT_WA_MIN_LEAD_SCORE, WhatsAppRouter, type WhatsAppTransport } from './whatsapp.js';

export function isWhatsAppEnabled(c: Config): boolean {
  return c.yes('WHATSAPP_ENABLED');
}

export function buildTemplate(c: Config, kind: 'intro' | 'followup' = 'intro'): string {
  const brand = c.get('BRAND', 'MSG Saathi');
  let body =
    `Hello,\n\nI'm the automated sales assistant for ${brand}. ` +
    'We help businesses create professional websites and streamline customer enquiries. ' +
    'Would you like details or a short demo?';
  if (kind === 'followup') {
    body =
      `Hello,\n\nI'm following up from ${brand}. ` +
      "If a website or customer-enquiry automation is relevant for your business, we'd be happy to discuss it. " +
      "No problem if now isn't the right time.";
  }
  const bookingUrl = c.get('BOOKING_URL');
  if (bookingUrl.startsWith('https://')) {
    body += `\n\nBooking link: ${bookingUrl}`;
  }
  return `${body}\n\nIf you prefer not to hear from us, reply STOP.\n${c.get('SENDER_NAME', brand)}`;
}

/** Detect untouched generic intro template drafts eligible for safe regeneration. */
export function isGenericDraft(message: Message): boolean {
  return (
    message.kind === 'intro' &&
    message.status === 'draft' &&
    message.approved === 0 &&
    message.sent_at === null &&
    message.mode === 'template' &&
    message.body.includes("I'm the automated sales assistant for")
  );
}

export function eligible(
  db: DB,
  lead: Lead | undefined,
  channel: 'email' | 'whatsapp',
): { ok: boolean; reason: string } {
  if (!lead || lead.demo || lead.suppression) return { ok: false, reason: 'demo or opted out' };
  const val = channel === 'email' ? lead.email : lead.phone;
  const consent = channel === 'email' ? lead.consent_email : lead.consent_wa;
  if (!val || !consent) return { ok: false, reason: 'missing contact or opt-in evidence' };
  if (db.suppression.has(val)) return { ok: false, reason: 'suppressed contact' };
  return { ok: true, reason: '' };
}

/**
 * Unified initial outreach channel selector (Phase 08):
 * - Preserves assigned channel once locked or after first delivery attempt.
 * - Email is primary for authorized recipients.
 * - WhatsApp only when enabled, no authorized email, score >= WA_MIN_LEAD_SCORE (default 80), and explicit WhatsApp opt-in.
 */
export function selectInitialChannel(db: DB, c: Config, lead: Lead): Channel {
  const attempted = db.messages.find(
    (m) =>
      m.lead_id === lead.id &&
      (m.channel === 'email' || m.channel === 'whatsapp') &&
      ['sending', 'sent', 'failed', 'bounced', 'uncertain'].includes(m.status),
  );
  if (attempted) return attempted.channel;

  const locked = db.routes.get(`${lead.id}:initial_channel`) as Channel | undefined;
  if (locked === 'email' || locked === 'whatsapp') return locked;

  if (lead.email && lead.consent_email) return 'email';

  const waEnabled = isWhatsAppEnabled(c);
  const waMinScore = c.num('WA_MIN_LEAD_SCORE', DEFAULT_WA_MIN_LEAD_SCORE, 0, 100);
  if (waEnabled && lead.phone && lead.consent_wa && lead.score >= waMinScore) {
    return 'whatsapp';
  }
  if (lead.email) return 'email';
  return 'manual';
}

export async function draftForLead(
  db: DB,
  c: Config,
  lead: Lead,
  model?: Model,
): Promise<boolean> {
  // Exactly one initial outreach channel per business.
  if (db.messages.some((m) => m.lead_id === lead.id && m.kind === 'intro' && m.status !== 'cancelled')) {
    return false;
  }
  const waEnabled = isWhatsAppEnabled(c);
  const channel: Channel = selectInitialChannel(db, c, lead);
  if (channel === 'email' || channel === 'whatsapp') {
    db.routes.set(`${lead.id}:initial_channel`, channel);
  }
  const check = channel === 'manual' ? { ok: false, reason: 'no contact' } : eligible(db, lead, channel);

  let subject = 'Website and customer enquiry support';
  let body = buildTemplate(c, 'intro');
  let mode: 'template' | 'manual' = 'template';
  let sourceProvider = 'template';
  const aiRequested = Boolean(model) && !lead.demo && c.get('DRAFT_MODE', 'template') === 'ai_review';
  let aiSucceeded = false;

  if (aiRequested && model) {
    const ai = await model.draft(lead);
    if (ai?.content) {
      if (ai.subject) subject = ai.subject;
      body = `${ai.content.slice(0, 1600)}\n\nIf you prefer not to hear from us, reply STOP.`;
      mode = 'manual';
      sourceProvider = ai.provider;
      aiSucceeded = true;
    } else {
      // Never auto-send generic fallback drafts when AI drafting was requested.
      sourceProvider = 'template_fallback';
    }
  }

  // AI-generated drafts and generic fallback drafts are never auto-approved.
  const isFallback = aiRequested && !aiSucceeded;
  const approved =
    !isFallback &&
    check.ok &&
    mode === 'template' &&
    c.yes('CAMPAIGN_APPROVED') &&
    (channel !== 'whatsapp' || waEnabled);
  const status = approved ? 'approved' : 'draft';
  return db.insertMessage({
    lead_id: lead.id,
    channel,
    kind: 'intro',
    subject,
    body,
    status,
    approved: approved ? 1 : 0,
    mode,
    sender_profile: 'primary',
  }) && (() => {
    const created = db.messages.find((m) => m.lead_id === lead.id && m.channel === channel && m.kind === 'intro');
    if (created) {
      created.revision = 1;
      created.source_provider = sourceProvider;
    }
    return true;
  })();
}

/**
 * Safely regenerate an unsent, unapproved generic intro draft.
 * Preserves the prior body in db.messageHistory; leaves draft untouched if AI fails or budget is exhausted.
 */
export async function regenerateDraft(
  db: DB,
  c: Config,
  model: Model,
  messageId: number,
): Promise<{ regenerated: boolean; reason: string; provider?: string; cached?: boolean }> {
  const m = db.getMessage(messageId);
  if (!m) return { regenerated: false, reason: 'Message not found' };
  if (m.status !== 'draft' || m.approved !== 0 || m.sent_at !== null) {
    return { regenerated: false, reason: 'Only unsent, unapproved drafts can be regenerated' };
  }
  if (!isGenericDraft(m)) {
    return { regenerated: false, reason: 'Message is not a generic template intro draft' };
  }
  const lead = db.getLead(m.lead_id);
  if (!lead || lead.demo || lead.suppression) {
    return { regenerated: false, reason: 'Lead is demo, missing, or suppressed' };
  }

  const ai = await model.draft(lead);
  if (!ai?.content) {
    return { regenerated: false, reason: 'AI draft unavailable; existing generic draft preserved' };
  }

  const prevRev = m.revision ?? 1;
  db.messageHistory.push({
    message_id: m.id,
    lead_id: m.lead_id,
    revision: prevRev,
    body: m.body,
    mode: m.mode,
    source_provider: m.source_provider ?? 'template',
    replaced_at: nowIso(),
    reason: 'safe_regenerate_generic',
  });

  if (ai.subject) m.subject = ai.subject;
  m.body = `${ai.content.slice(0, 1600)}\n\nIf you prefer not to hear from us, reply STOP.`;
  m.mode = 'manual';
  m.status = 'draft';
  m.approved = 0;
  m.revision = prevRev + 1;
  m.source_provider = ai.provider;

  db.audit(
    'draft_regenerated',
    `msg=${m.id} rev=${m.revision} provider=${ai.provider} cached=${ai.cached ? 'yes' : 'no'}`,
    m.lead_id,
  );
  return {
    regenerated: true,
    reason: 'Regenerated safely (kept unapproved for review)',
    provider: ai.provider,
    cached: ai.cached,
  };
}

export function autoApproveTemplates(db: DB, c: Config): number {
  if (!c.yes('CAMPAIGN_APPROVED')) return 0;
  const waEnabled = isWhatsAppEnabled(c);
  let approved = 0;
  for (const m of db.messages) {
    if (m.status !== 'draft' || m.mode !== 'template') continue;
    if (m.source_provider === 'template_fallback') continue;
    if (m.kind !== 'intro' && m.kind !== 'followup') continue;
    if (m.channel !== 'email' && m.channel !== 'whatsapp') continue;
    if (m.channel === 'whatsapp' && !waEnabled) continue;
    const lead = db.getLead(m.lead_id);
    if (!eligible(db, lead, m.channel).ok) continue;
    m.status = 'approved';
    m.approved = 1;
    approved += 1;
  }
  return approved;
}

export function scheduleFollowups(db: DB, c: Config, nowMs = Date.now()): number {
  const minHours = Math.max(48, c.num('MIN_FOLLOWUP_HOURS', 48, 48, 720));
  const cutoffMs = nowMs - minHours * 3600 * 1000;
  let count = 0;
  for (const m of db.messages) {
    if (m.kind !== 'intro' || m.status !== 'sent' || !m.sent_at) continue;
    if (Date.parse(m.sent_at) > cutoffMs) continue;
    const lead = db.getLead(m.lead_id);
    if (!lead || lead.stage !== 'contacted' || lead.suppression) continue;
    // Stop follow-ups immediately if any reply exists.
    if (db.replies.some((r) => r.lead_id === lead.id)) continue;
    // Maximum ONE follow-up per lead across all channels.
    if (db.messages.some((x) => x.lead_id === lead.id && x.kind === 'followup' && x.status !== 'cancelled')) {
      continue;
    }
    if (m.channel !== 'email') continue;
    if (!eligible(db, lead, 'email').ok) continue;
    const approved = c.yes('CAMPAIGN_APPROVED');
    if (
      db.insertMessage({
        lead_id: lead.id,
        channel: 'email',
        kind: 'followup',
        subject: 'Re: Website and customer enquiry support',
        body: buildTemplate(c, 'followup'),
        status: approved ? 'approved' : 'draft',
        approved: approved ? 1 : 0,
        mode: 'template',
        sender_profile: m.sender_profile || 'primary',
      })
    ) {
      count += 1;
    }
  }
  return count;
}

export interface DispatchOptions {
  transport?: SmtpTransport;
  router?: SmtpRouter;
  waTransport?: WhatsAppTransport;
  waRouter?: WhatsAppRouter;
  stateFile?: string;
  nowMs?: number;
  shouldAbort?: () => boolean;
}

export async function dispatchMessages(
  db: DB,
  c: Config,
  live = false,
  options: DispatchOptions = {},
): Promise<number> {
  if (!live || !c.yes('LIVE_SEND') || !c.yes('CAMPAIGN_APPROVED')) return 0;
  const waEnabled = isWhatsAppEnabled(c);
  const nowMs = options.nowMs ?? Date.now();
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const followCap = c.num('DAILY_FOLLOWUP_CAP', 3, 0, 100);
  const router = options.router ?? new SmtpRouter(c);
  const transport = options.transport ?? createNodemailerTransport();
  const waRouter = options.waRouter ?? new WhatsAppRouter(c);
  const waTransport = options.waTransport ?? createMetaWhatsAppTransport();
  let sent = 0;

  for (const m of db.messages) {
    if (options.shouldAbort?.()) break;
    if (m.status !== 'approved' || m.approved !== 1) continue;
    if (m.source_provider === 'template_fallback' && c.yes('AUTO_SEND')) {
      db.audit('fallback_draft_blocked', `Skipped generic fallback message #${m.id}`, m.lead_id);
      continue;
    }
    if (m.channel !== 'email' && m.channel !== 'whatsapp') continue;
    if (m.channel === 'whatsapp' && !waEnabled) {
      db.audit('whatsapp_disabled', `Skipped message #${m.id} (WHATSAPP_ENABLED=false)`, m.lead_id);
      continue;
    }
    const lead = db.getLead(m.lead_id);
    if (!lead || !eligible(db, lead, m.channel).ok) continue;
    const contact = m.channel === 'email' ? lead.email : lead.phone;

    // Prevent duplicate introductions across ALL sender accounts, channels, and matching business records.
    const bizKey = `${lead.company.trim().toLowerCase()}|${lead.city.trim().toLowerCase()}`;
    const dupIntroAcrossChannels =
      m.kind === 'intro' &&
      db.messages.some((x) => {
        if (x.id === m.id || x.kind !== 'intro') return false;
        if (!['sending', 'sent', 'failed', 'bounced', 'uncertain'].includes(x.status)) return false;
        if (x.lead_id === lead.id) return true;
        const other = db.getLead(x.lead_id);
        if (!other) return false;
        const otherBizKey = `${other.company.trim().toLowerCase()}|${other.city.trim().toLowerCase()}`;
        return (
          (Boolean(lead.email) && other.email === lead.email) ||
          (Boolean(lead.phone) && other.phone === lead.phone) ||
          (Boolean(lead.company.trim()) && otherBizKey === bizKey)
        );
      });
    const dupSameKindContact = db.messages.some((x) => {
      if (x.id === m.id || x.kind !== m.kind) return false;
      if (!['sending', 'sent', 'uncertain'].includes(x.status)) return false;
      if (x.lead_id === lead.id && x.channel === m.channel) return true;
      const other = db.getLead(x.lead_id);
      if (!other || x.channel !== m.channel) return false;
      const otherContact = m.channel === 'email' ? other.email : other.phone;
      return otherContact === contact;
    });
    if (dupIntroAcrossChannels || dupSameKindContact || db.suppression.has(contact)) continue;

    if (m.kind === 'followup') {
      if (db.replies.some((r) => r.lead_id === lead.id)) {
        m.status = 'cancelled';
        continue;
      }
      const fToday = db.messages.filter(
        (x) =>
          x.kind === 'followup' &&
          ['sent', 'sending', 'uncertain'].includes(x.status) &&
          x.sent_at?.slice(0, 10) === day,
      ).length;
      if (fToday >= followCap) continue;
    }

    // Lock initial channel assignment on first delivery attempt.
    if (m.kind === 'intro') {
      db.routes.set(`${lead.id}:initial_channel`, m.channel);
    }

    if (m.channel === 'email') {
      let resolved;
      try {
        resolved = router.resolveForLead(db, lead.id);
      } catch (err) {
        db.audit('route_needs_review', err instanceof Error ? err.message : 'RouteError', lead.id);
        continue;
      }

      const quota = router.checkQuota(db, resolved, day, nowMs);
      if (!quota.allowed) {
        if (quota.pauseScope && quota.reason) {
          router.pauseScope(db, quota.pauseScope, quota.reason);
        }
        // Never rotate to another sender account to bypass quotas or restrictions.
        if (quota.pauseScope === 'global') break;
        continue;
      }

      m.status = 'sending';
      m.sent_at = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, '+00:00');
      m.sender_profile = resolved.id;
      router.recordAttempt(db, resolved, day, nowMs);

      const result = await transport.send(resolved, {
        to: contact,
        subject: m.subject,
        body: m.body,
      });

      if (result.outcome === 'accepted') {
        m.status = 'sent';
        m.remote_id = result.remoteId ?? 'smtp-accepted';
        m.error = '';
        if (['discovered', 'qualified', 'research', 'contacted'].includes(lead.stage)) {
          lead.stage = 'contacted';
          lead.updated_at = nowIso();
        }
        db.audit('send_accepted', `email:${resolved.id}`, lead.id);
        sent += 1;
      } else if (result.outcome === 'bounced') {
        m.status = 'bounced';
        m.error = `${result.code ?? 'BOUNCE'}: ${result.error ?? 'Recipient rejected'}`.slice(0, 200);
        db.audit('send_bounced', `email:${resolved.id} ${m.error}`, lead.id);
      } else if (result.outcome === 'uncertain') {
        m.status = 'uncertain';
        m.error = `${result.code ?? 'UNCERTAIN'}: ${result.error ?? 'Delivery uncertain'}`.slice(0, 200);
        db.audit('send_needs_reconciliation', `email:${resolved.id} ${m.error}`, lead.id);
      } else {
        m.status = 'failed';
        m.error = `${result.code ?? 'FAILED'}: ${result.error ?? 'Send failed'}`.slice(0, 200);
        db.audit('send_failed', `email:${resolved.id} ${m.error}`, lead.id);
        if (/^(421|429|450|451|535|554)$/.test(String(result.code ?? '')) || /rate|quota|limit|blocked|auth/i.test(m.error)) {
          router.pauseScope(db, `sender:${resolved.id}`, m.error);
          if (/^(421|429|535|554)$/.test(String(result.code ?? '')) && resolved.provider === 'brevo') {
            router.pauseScope(db, `provider:${resolved.provider}`, m.error);
          }
        }
      }
    } else {
      // Official Meta WhatsApp Cloud API path (disabled unless WHATSAPP_ENABLED=true).
      const isBusinessInitiated = m.kind !== 'response' || m.mode === 'template';
      if (isBusinessInitiated && lead.score < waRouter.minLeadScore) {
        db.audit('wa_quality_gate', `Skipped lead #${lead.id} (score ${lead.score} < ${waRouter.minLeadScore})`, lead.id);
        continue;
      }
      if (!isBusinessInitiated && !waRouter.isWithinCustomerWindow(db, lead.id, nowMs)) {
        db.audit('wa_window_closed', `Free-form reply blocked outside 24h window for msg #${m.id}`, lead.id);
        continue;
      }

      let waCfg;
      try {
        waCfg = waRouter.resolveForLead(db, lead.id);
      } catch (err) {
        db.audit('wa_route_needs_review', err instanceof Error ? err.message : 'WaRouteError', lead.id);
        continue;
      }

      const waQuota = waRouter.checkQuota(db, waCfg, day);
      if (!waQuota.allowed) {
        if (waQuota.pauseScope && waQuota.reason) {
          waRouter.pauseScope(db, waQuota.pauseScope, waQuota.reason);
        }
        // Never switch numbers to bypass quotas or restrictions.
        if (waQuota.pauseScope === 'global' || waQuota.pauseScope === 'wa:global') break;
        continue;
      }

      if (isBusinessInitiated && (!waCfg.approvedTemplate || m.mode !== 'template')) {
        db.audit('wa_template_required', `Approved template required for business-initiated msg #${m.id}`, lead.id);
        continue;
      }

      m.status = 'sending';
      m.sent_at = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, '+00:00');
      m.sender_profile = waCfg.id;
      waRouter.recordAttempt(db, waCfg, day, nowMs);

      const res = isBusinessInitiated
        ? await waTransport.sendTemplate(waCfg, {
            to: contact,
            templateName: waCfg.approvedTemplate,
            languageCode: waCfg.templateLanguage,
          })
        : await waTransport.sendText(waCfg, { to: contact, body: m.body });

      if (res.outcome === 'accepted') {
        m.remote_id = res.remoteId ?? 'wa-accepted';
        m.status = 'sent';
        m.wa_delivery_status = 'sent';
        m.wa_status_at = nowIso();
        m.error = '';
        if (['discovered', 'qualified', 'research', 'contacted'].includes(lead.stage)) {
          lead.stage = 'contacted';
          lead.updated_at = nowIso();
        }
        db.audit('send_accepted', `whatsapp:${waCfg.id}`, lead.id);
        sent += 1;
      } else if (res.outcome === 'uncertain') {
        m.status = 'uncertain';
        m.error = `${res.code ?? 'UNCERTAIN'}: ${res.error ?? 'Delivery uncertain'}`.slice(0, 200);
        db.audit('send_needs_reconciliation', `whatsapp:${waCfg.id} ${m.error}`, lead.id);
      } else {
        m.status = 'failed';
        m.wa_delivery_status = 'failed';
        m.wa_status_at = nowIso();
        m.error = `${res.code ?? 'FAILED'}: ${res.error ?? 'Send failed'}`.slice(0, 200);
        db.audit('send_failed', `whatsapp:${waCfg.id} ${m.error}`, lead.id);
        if (res.restrictScope === 'number') {
          waRouter.pauseScope(db, `wa:number:${waCfg.id}`, m.error);
        } else if (res.restrictScope === 'waba') {
          waRouter.pauseScope(db, `wa:waba:${waCfg.wabaId}`, m.error);
        }
      }
    }
  }

  const stateFile = options.stateFile ?? c.get('STATE_FILE');
  if (stateFile) db.saveState(stateFile);
  return sent;
}

export function buildComposeUrl(db: DB, messageId: number): { url: string; channel: Channel } {
  const m = db.getMessage(messageId);
  if (!m) throw new Error('Message not found');
  const lead = db.getLead(m.lead_id);
  if (!lead) throw new Error('Lead not found');
  if (m.status !== 'draft' && m.status !== 'approved') throw new Error('Draft is not active');
  if (m.channel !== 'email' && m.channel !== 'whatsapp') throw new Error('No contact channel');
  const check = eligible(db, lead, m.channel);
  if (!check.ok) throw new Error(check.reason);
  if (m.channel === 'whatsapp') {
    const params = new URLSearchParams({ text: m.body });
    return { url: `https://wa.me/${lead.phone.replace(/^\+/, '')}?${params.toString()}`, channel: 'whatsapp' };
  }
  const params = new URLSearchParams({ subject: m.subject, body: m.body });
  return { url: `mailto:${encodeURIComponent(lead.email).replace(/%40/g, '@')}?${params.toString()}`, channel: 'email' };
}
