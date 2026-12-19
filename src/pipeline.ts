/** Pipeline orchestration & demo fixture ported from saathi/pipeline.py (Phase 01: separated budgets & safe regen). */

import type { Config } from './config.js';
import { type DB, type LeadInput, nowIso } from './db.js';
import { discoverOverpass, type OverpassOptions } from './discovery.js';
import { enrichMissingEmails } from './enrichment.js';
import { Model, type LlmTransport, type ModelStats } from './llm.js';
import {
  autoApproveTemplates,
  dispatchMessages,
  draftForLead,
  isGenericDraft,
  regenerateDraft,
  scheduleFollowups,
} from './messaging.js';
import { assess } from './qualification.js';

export const DEMO_LEADS: LeadInput[] = [
  { company: 'SIMULATED Business 01', city: 'Demo City', category: 'bakery', website: '', source_url: 'https://example.invalid/demo/1', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 02', city: 'Demo City', category: 'agency', website: '', source_url: 'https://example.invalid/demo/2', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 03', city: 'Demo City', category: 'salon', website: '', source_url: 'https://example.invalid/demo/3', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 04', city: 'Demo City', category: 'bakery', website: '', source_url: 'https://example.invalid/demo/4', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 05', city: 'Demo City', category: 'agency', website: '', source_url: 'https://example.invalid/demo/5', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 06', city: 'Demo City', category: 'salon', website: '', source_url: 'https://example.invalid/demo/6', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 07', city: 'Demo City', category: 'bakery', website: '', source_url: 'https://example.invalid/demo/7', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 08', city: 'Demo City', category: 'agency', website: '', source_url: 'https://example.invalid/demo/8', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 09', city: 'Demo City', category: 'salon', website: '', source_url: 'https://example.invalid/demo/9', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 10', city: 'Demo City', category: 'bakery', website: '', source_url: 'https://example.invalid/demo/10', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 11', city: 'Demo City', category: 'agency', website: '', source_url: 'https://example.invalid/demo/11', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
  { company: 'SIMULATED Business 12', city: 'Demo City', category: 'salon', website: '', source_url: 'https://example.invalid/demo/12', signal: 'website_issue_verified', evidence: 'Synthetic test evidence; not a real business' },
];

export function qualifyLeads(db: DB): number {
  let count = 0;
  for (const lead of db.leads) {
    if (!['discovered', 'research', 'qualified'].includes(lead.stage) || lead.suppression !== 0) {
      continue;
    }
    const { score, reason, fit, breakdown, recommended } = assess(lead);
    const prevStage = lead.stage;
    lead.score = score;
    lead.reason = reason;
    lead.score_breakdown = breakdown;
    lead.recommended_service = recommended.label;
    lead.stage = fit ? 'qualified' : 'research';
    lead.updated_at = nowIso();
    if (fit && prevStage !== 'qualified' && !lead.demo) {
      db.audit('qualified', `${reason} | service=${recommended.label}`, lead.id);
      count += 1;
    }
  }
  return count;
}

export async function runCycle(
  db: DB,
  c: Config,
  options: {
    live?: boolean;
    demo?: boolean;
    discover?: boolean;
    enrich?: boolean;
    overpass?: OverpassOptions;
    fetchFn?: typeof fetch;
    regenerateGeneric?: boolean;
    transport?: LlmTransport;
    model?: Model;
  } = {},
): Promise<{
  discovered: number;
  qualified_new_real: number;
  enriched: number;
  drafted: number;
  regenerated: number;
  sent_accepted: number;
  errors: number;
  discovery_cached: boolean;
  llm: ModelStats;
}> {
  const started = Date.now();
  const demo = Boolean(options.demo);
  const live = Boolean(options.live);
  const limit = c.num('MAX_BATCH', 1000, 1, 1000);
  let added = 0;
  let enriched = 0;
  let drafted = 0;
  let regenerated = 0;
  let sent = 0;
  let errors = 0;
  let discoveryCached = false;

  // 1. Optional Overpass discovery (zero AI calls; cached & rate-limited).
  if (options.discover && !demo && c.get('DISCOVERY_PROVIDER', 'csv').toLowerCase() === 'overpass') {
    try {
      const found = await discoverOverpass(db, c, {
        ...options.overpass,
        fetchFn: options.overpass?.fetchFn ?? options.fetchFn,
      });
      discoveryCached = found.cached;
      for (const item of found.rows) {
        const res = db.add(item, false);
        if (res.isNew) added += 1;
        if (added >= limit) break;
      }
    } catch (err) {
      db.audit('source_error', err instanceof Error ? err.message : 'DiscoveryError');
      errors += 1;
    }
  }

  // 2. Deterministic qualification BEFORE any AI call.
  let qualified = qualifyLeads(db);

  // 3. Optional public business email enrichment (zero AI calls; robots.txt & cached).
  if ((options.enrich || c.yes('ENRICH_EMAILS')) && !demo) {
    try {
      const enr = await enrichMissingEmails(db, c, { fetchFn: options.fetchFn });
      enriched = enr.enriched;
      if (enriched > 0) {
        qualified += qualifyLeads(db);
      }
    } catch (err) {
      db.audit('enrich_error', err instanceof Error ? err.message : 'EnrichError');
      errors += 1;
    }
  }

  const model = options.model ?? new Model(c, { db, transport: options.transport });

  // 4. AI research runs under its own LLM_RESEARCH_LIMIT budget on deterministically qualified leads.
  if (c.yes('AI_RESEARCH') && c.yes('ALLOW_CLOUD_AI') && !demo) {
    const researchCandidates = db.leads
      .filter((l) => l.stage === 'qualified' && l.demo === 0 && !db.insights.has(l.id))
      .sort((a, b) => b.score - a.score || a.id - b.id)
      .slice(0, limit);
    for (const lead of researchCandidates) {
      try {
        const res = await model.research(lead);
        if (res?.content) {
          db.insights.set(lead.id, { notes: res.content.slice(0, 2000), created_at: nowIso() });
        }
      } catch (err) {
        db.audit('research_error', err instanceof Error ? err.name : 'Error', lead.id);
        errors += 1;
      }
    }
  }

  const candidates = db.leads
    .filter(
      (l) =>
        l.stage === 'qualified' &&
        l.suppression === 0 &&
        !db.messages.some((m) => m.lead_id === l.id && m.kind === 'intro' && m.status !== 'cancelled'),
    )
    .sort((a, b) => a.demo - b.demo || b.score - a.score || a.id - b.id)
    .slice(0, limit);

  for (const lead of candidates) {
    try {
      if (await draftForLead(db, c, lead, model)) drafted += 1;
    } catch (err) {
      db.audit('draft_error', err instanceof Error ? err.name : 'Error', lead.id);
      errors += 1;
    }
  }

  // Optional safe regeneration of existing unsent, unapproved generic intro drafts.
  if (options.regenerateGeneric && !demo) {
    const regenTargets = db.messages.filter((m) => isGenericDraft(m)).slice(0, limit);
    for (const msg of regenTargets) {
      try {
        const out = await regenerateDraft(db, c, model, msg.id);
        if (out.regenerated) regenerated += 1;
      } catch (err) {
        db.audit('draft_error', err instanceof Error ? err.name : 'Error', msg.lead_id);
        errors += 1;
      }
    }
  }

  drafted += scheduleFollowups(db, c);
  autoApproveTemplates(db, c);
  if (!demo && c.yes('AUTO_SEND')) {
    sent = await dispatchMessages(db, c, live);
  }

  db.recordRun({
    ts: nowIso(),
    discovered: added,
    qualified,
    drafted,
    sent,
    errors,
    duration_ms: Date.now() - started,
  });

  return {
    discovered: added,
    qualified_new_real: qualified,
    enriched,
    drafted,
    regenerated,
    sent_accepted: sent,
    errors,
    discovery_cached: discoveryCached,
    llm: model.getStats(),
  };
}
