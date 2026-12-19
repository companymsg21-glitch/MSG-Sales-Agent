/**
 * Phase 08 — Deterministic 0–100 lead scoring & MSG Saathi service recommendation.
 * Rubric (total 100):
 *  - Service requirement match: 30
 *  - Verified business need: 25
 *  - Purchase intent evidence: 20
 *  - Business relevance: 15
 *  - Verified contact quality: 10
 * Never invents purchase intent or business problems; records explicit reasons and evidence.
 */
import type { Lead } from './db.js';

export type ServiceCategory =
  | 'websites'
  | 'applications'
  | 'automation'
  | 'white_label_development';

export interface ScoreBreakdown {
  serviceMatch: number;
  businessNeed: number;
  purchaseIntent: number;
  businessRelevance: number;
  contactQuality: number;
  reasons: string[];
  evidence: string[];
}

export interface ServiceRecommendation {
  category: ServiceCategory;
  label: string;
}

export const FIT = new Set([
  'salon',
  'beauty',
  'hairdresser',
  'bakery',
  'restaurant',
  'clinic',
  'dentist',
  'doctors',
  'coaching',
  'school',
  'agency',
  'digital agency',
  'marketing agency',
  'ecommerce',
  'retail',
]);

const AGENCY_CATS = new Set(['agency', 'digital agency', 'marketing agency']);
const APP_CATS = new Set(['ecommerce', 'retail']);
const BOOKING_CATS = new Set(['salon', 'beauty', 'hairdresser', 'bakery', 'clinic', 'dentist', 'doctors']);

export const SIGNALS: Record<string, { needPts: number; intentPts: number; label: string; servicePts: number }> = {
  website_unlisted: {
    servicePts: 22,
    needPts: 18,
    intentPts: 0,
    label: 'Website absent from source only; verify',
  },
  website_listed: {
    servicePts: 16,
    needPts: 8,
    intentPts: 0,
    label: 'Website listed; opportunity not proven',
  },
  website_issue_verified: {
    servicePts: 30,
    needPts: 25,
    intentPts: 0,
    label: 'Recorded website issue',
  },
  hiring_developer_verified: {
    servicePts: 30,
    needPts: 25,
    intentPts: 12,
    label: 'Recorded developer hiring signal',
  },
  requested_quote: {
    servicePts: 30,
    needPts: 25,
    intentPts: 20,
    label: 'Recorded service inquiry',
  },
  requested_demo: {
    servicePts: 30,
    needPts: 25,
    intentPts: 20,
    label: 'Recorded demo request',
  },
};

export function recommendServiceInfo(lead: Lead): ServiceRecommendation {
  const cat = (lead.category ?? '').trim().toLowerCase();
  const sig = (lead.signal ?? '').trim().toLowerCase();
  if (AGENCY_CATS.has(cat) || sig === 'hiring_developer_verified') {
    return { category: 'white_label_development', label: 'White-Label Development' };
  }
  if (APP_CATS.has(cat) || sig.includes('app')) {
    return { category: 'applications', label: 'Custom Application Development' };
  }
  if (sig.includes('website_issue')) {
    return { category: 'websites', label: 'Website Audit & Redesign' };
  }
  if (!lead.website && BOOKING_CATS.has(cat)) {
    return { category: 'websites', label: 'Website & Booking Setup' };
  }
  if (!lead.website) {
    return { category: 'websites', label: 'Business Website Launch' };
  }
  return { category: 'automation', label: 'Customer Enquiry Automation' };
}

export function assess(lead: Lead): {
  score: number;
  reason: string;
  fit: boolean;
  breakdown: ScoreBreakdown;
  recommended: ServiceRecommendation;
} {
  const cat = (lead.category ?? '').trim().toLowerCase();
  const sig = (lead.signal ?? '').trim().toLowerCase();
  const hasEvidence = Boolean((lead.evidence ?? '').trim());
  const sigEntry = hasEvidence ? SIGNALS[sig] : undefined;
  const isFitCat = FIT.has(cat);

  const reasons: string[] = [];
  const evidence: string[] = [];

  // 1. Service requirement match (0–30)
  let serviceMatch = 0;
  if (sigEntry) {
    serviceMatch = sigEntry.servicePts;
    reasons.push(`Service match (${serviceMatch}/30): ${sigEntry.label}`);
    evidence.push(lead.evidence.trim().slice(0, 200));
  } else if (isFitCat) {
    serviceMatch = 18;
    reasons.push('Service match (18/30): Target business category');
  }
  serviceMatch = Math.min(30, serviceMatch);

  // 2. Verified business need (0–25) — NEVER invent problems without evidence or explicit reply.
  let businessNeed = 0;
  if (lead.need === 1) {
    businessNeed = 25;
    reasons.push('Verified need (25/25): Confirmed via prospect reply');
  } else if (sigEntry) {
    businessNeed = sigEntry.needPts;
    reasons.push(`Verified need (${businessNeed}/25): ${sigEntry.label}`);
  } else if (hasEvidence) {
    reasons.push('Verified need (0/25): No recognized problem signal');
  }
  businessNeed = Math.min(25, businessNeed);

  // 3. Purchase intent evidence (0–20) — NEVER invent intent.
  let purchaseIntent = 0;
  if (sigEntry && sigEntry.intentPts > 0) {
    purchaseIntent = sigEntry.intentPts;
    reasons.push(`Purchase intent (${purchaseIntent}/20): ${sigEntry.label}`);
  }
  if (['interested', 'meeting_booked', 'closed_won'].includes(lead.stage) || lead.need === 1) {
    purchaseIntent = Math.max(purchaseIntent, 10);
  }
  if (lead.budget === 1) {
    purchaseIntent = Math.min(20, purchaseIntent + 5);
    reasons.push('Purchase intent: Budget evidence recorded');
  }
  if (lead.timeline === 1) {
    purchaseIntent = Math.min(20, purchaseIntent + 5);
    reasons.push('Purchase intent: Timeline evidence recorded');
  }
  purchaseIntent = Math.min(20, purchaseIntent);

  // 4. Business relevance (0–15)
  let businessRelevance = 0;
  if (isFitCat) {
    businessRelevance += 8;
    reasons.push('Relevance: Target industry');
  }
  if ((lead.city ?? '').trim()) businessRelevance += 3;
  if ((lead.source_url ?? '').trim()) {
    businessRelevance += 4;
    reasons.push('Relevance: Source URL recorded');
    evidence.push(`Source: ${lead.source_url.trim().slice(0, 200)}`);
  }
  businessRelevance = Math.min(15, businessRelevance);

  // 5. Verified contact quality (0–10)
  let contactQuality = 0;
  const hasEmail = Boolean((lead.email ?? '').trim());
  const hasPhone = Boolean((lead.phone ?? '').trim());
  const hasEmailSrc = Boolean((lead.email_source_url || lead.source_url || '').trim());
  if (hasEmail && hasEmailSrc) {
    contactQuality += 5;
  } else if (hasPhone) {
    contactQuality += 3;
  }
  if (lead.consent_email || lead.consent_wa) {
    contactQuality += 5;
    reasons.push('Contact quality: Explicit opt-in recorded');
  }
  contactQuality = Math.min(10, contactQuality);

  const score = Math.min(100, serviceMatch + businessNeed + purchaseIntent + businessRelevance + contactQuality);
  const recommended = recommendServiceInfo(lead);

  return {
    score,
    reason: reasons.join('; '),
    fit: score >= 60 && Boolean((lead.source_url ?? '').trim() && hasEvidence),
    breakdown: {
      serviceMatch,
      businessNeed,
      purchaseIntent,
      businessRelevance,
      contactQuality,
      reasons,
      evidence: Array.from(new Set(evidence)),
    },
    recommended,
  };
}

export function bantCount(lead: Lead): number {
  return (
    (lead.budget ? 1 : 0) +
    (lead.authority ? 1 : 0) +
    (lead.need ? 1 : 0) +
    (lead.timeline ? 1 : 0)
  );
}
