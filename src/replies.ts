/**
 * Phase 08 — Conversation Intelligence: deterministic reply classification,
 * safe contextual reply drafts (never promises discounts/dates/commitments),
 * immediate cross-channel opt-out suppression, and operator escalation.
 */
import type { Config } from './config.js';
import { type Channel, type DB, nowIso } from './db.js';
import { eligible } from './messaging.js';
import { recommendServiceInfo } from './qualification.js';

const OPT_OUT_RE =
  /\b(stop|unsubscribe|remove me|do not contact|don't contact|no more|mat bhej)\b|बंद करो|मैसेज मत/i;
const NOT_INTERESTED_RE =
  /\b(not interested|no thanks|no thank you|nahi chahiye|already have a|not looking|pass for now)\b|नहीं चाहिए/i;
const PRICING_RE =
  /\b(price|cost|quote|pricing|budget|discount|payment|negotiat\w*|rate card|fees|kitna|kitne)\b|कीमत|कितना/i;
const MEETING_RE =
  /\b(meeting|call me|schedule|book a call|zoom|google meet|demo|talk tomorrow|slot)\b|डेमो|कॉल/i;
const INTEREST_RE =
  /\b(interested|yes|details|send info|interested in|sure|let's talk|share more)\b|हाँ|हां|जानकारी/i;
const COMMITMENT_RE =
  /\b(guarantee|deadline|by friday|by monday|fixed price|lowest price|best price|discount|contract|sla)\b/i;

export type ReplyIntent =
  | 'opt_out'
  | 'not_interested'
  | 'pricing_request'
  | 'meeting_request'
  | 'interested'
  | 'uncertain';

export function classifyReply(body: string): ReplyIntent {
  if (OPT_OUT_RE.test(body)) return 'opt_out';
  if (NOT_INTERESTED_RE.test(body)) return 'not_interested';
  if (PRICING_RE.test(body)) return 'pricing_request';
  if (MEETING_RE.test(body)) return 'meeting_request';
  if (INTEREST_RE.test(body)) return 'interested';
  return 'uncertain';
}

function escalationFor(intent: ReplyIntent, body: string): { needsOperator: boolean; reason: string } {
  if (intent === 'pricing_request') {
    return {
      needsOperator: true,
      reason: 'Pricing or negotiation request requires operator approval before quoting',
    };
  }
  if (intent === 'meeting_request') {
    return {
      needsOperator: true,
      reason: 'Meeting request requires operator slot confirmation',
    };
  }
  if (COMMITMENT_RE.test(body)) {
    return {
      needsOperator: true,
      reason: 'Reply references commitments, discounts, or deadlines; operator review required',
    };
  }
  if (intent === 'uncertain') {
    return {
      needsOperator: true,
      reason: 'Ambiguous reply requires operator review',
    };
  }
  return { needsOperator: false, reason: '' };
}

function buildContextualDraft(
  intent: ReplyIntent,
  brand: string,
  serviceLabel: string,
  bookingUrl: string,
): { subject: string; body: string } | null {
  const safeBooking = bookingUrl.startsWith('https://') ? `\nBooking link: ${bookingUrl}` : '';
  const footer = '\n\nIf you prefer not to hear from us, reply STOP.';

  if (intent === 'interested') {
    return {
      subject: `Re: ${serviceLabel} — ${brand}`,
      body:
        `Thanks for your interest in ${brand}. For ${serviceLabel}, could you share your brief requirements ` +
        `so our team can prepare relevant details for your review?${safeBooking}${footer}`,
    };
  }
  if (intent === 'pricing_request') {
    return {
      subject: `Re: Scope details for ${serviceLabel} — ${brand}`,
      body:
        `Thanks for asking about pricing for ${serviceLabel}. Because scope varies by business, ` +
        `our team reviews requirements first before sharing a formal estimate. ` +
        `Please share your key goals so an operator can follow up with approved details.${footer}`,
    };
  }
  if (intent === 'meeting_request') {
    return {
      subject: `Re: Scheduling a call — ${brand}`,
      body:
        `Thanks for requesting a conversation with ${brand} regarding ${serviceLabel}. ` +
        (safeBooking
          ? `You may review available times here:${safeBooking}`
          : 'Please share two preferred time windows and our team will confirm availability.') +
        footer,
    };
  }
  if (intent === 'uncertain') {
    return {
      subject: `Re: Follow-up from ${brand}`,
      body:
        `Thank you for replying to ${brand}. Could you clarify how we can best help regarding ${serviceLabel}? ` +
        `Our team will review and respond shortly.${footer}`,
    };
  }
  return null;
}

export function recordReply(
  db: DB,
  c: Config,
  leadId: number,
  channel: Channel,
  body: string,
  externalId: string,
): { recorded: boolean; intent?: ReplyIntent; needsOperator?: boolean; escalationReason?: string } {
  const lead = db.getLead(leadId);
  if (!lead) throw new Error('Unknown lead');
  const trimmed = body.trim().slice(0, 6000);
  if (!trimmed) return { recorded: false };

  const intent = classifyReply(trimmed);
  if (!db.insertReply(leadId, channel, externalId, trimmed, intent)) {
    return { recorded: false };
  }

  const esc = escalationFor(intent, trimmed);
  const storedReply = db.replies[db.replies.length - 1];
  if (storedReply) {
    storedReply.needs_operator = esc.needsOperator;
    storedReply.escalation_reason = esc.reason;
  }

  // Stop all scheduled drafts / follow-ups immediately when any reply arrives.
  for (const m of db.messages) {
    if (m.lead_id === leadId && (m.status === 'draft' || m.status === 'approved')) {
      m.status = 'cancelled';
    }
  }

  if (!lead.suppression && !['closed_won', 'closed_lost', 'meeting_booked'].includes(lead.stage)) {
    const stageMap: Record<ReplyIntent, string> = {
      opt_out: 'opted_out',
      not_interested: 'closed_lost',
      pricing_request: 'needs_review',
      meeting_request: 'needs_review',
      interested: 'interested',
      uncertain: 'needs_review',
    };
    lead.stage = stageMap[intent];
    lead.updated_at = nowIso();
    if (intent === 'interested' || intent === 'pricing_request' || intent === 'meeting_request') {
      lead.need = 1;
    }
  }

  if (intent === 'opt_out') {
    // Immediate cross-channel suppression across email and phone/WhatsApp.
    db.stop(leadId, 'Recipient opted out');
  } else if (intent !== 'not_interested') {
    const brand = c.get('BRAND', 'MSG Saathi');
    const serviceLabel = recommendServiceInfo(lead).label;
    const draft = buildContextualDraft(intent, brand, serviceLabel, c.get('BOOKING_URL'));
    if (draft) {
      const targetChannel: Channel =
        channel === 'email' && eligible(db, lead, 'email').ok
          ? 'email'
          : channel === 'whatsapp' && eligible(db, lead, 'whatsapp').ok
            ? 'whatsapp'
            : eligible(db, lead, 'email').ok
              ? 'email'
              : 'manual';
      // Contextual reply drafts ALWAYS require operator approval (never promise discounts/dates/commitments automatically).
      db.insertMessage({
        lead_id: leadId,
        channel: targetChannel,
        kind: 'response',
        subject: draft.subject,
        body: draft.body,
        status: 'draft',
        approved: 0,
        mode: 'manual',
      });
    }
  }

  if (esc.needsOperator) {
    db.audit('operator_escalation', `${intent}: ${esc.reason}`, leadId);
  }
  db.audit('reply_classified', intent, leadId);
  return {
    recorded: true,
    intent,
    needsOperator: esc.needsOperator,
    escalationReason: esc.reason,
  };
}
