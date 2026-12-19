/**
 * Phase 06 — Server-side validated runtime settings (non-secret operational parameters only).
 * Never stores secrets or bypasses WHATSAPP_ENABLED / LIVE_SEND / AUTO_SEND / CAMPAIGN_APPROVED env gates.
 */
import { Config } from './config.js';
import { DEFAULT_GLOBAL_DAILY_CAP, DEFAULT_SEND_INTERVAL_SECONDS } from './router.js';

export interface OperationalSettings {
  discoveryIntervalSeconds?: number;
  sendIntervalSeconds?: number;
  globalDailyCap?: number;
  brevoDailyCap?: number;
  smtpDailyCap?: number;
  senderDailyCap?: number;
  osmCategory?: string;
  targetCity?: string;
  overpassBbox?: string;
  llmResearchLimit?: number;
  llmDraftLimit?: number;
}

const SAFE_TEXT = /^[a-zA-Z0-9,\s._\-/]{0,120}$/;

function assertInt(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function validateSettingsPatch(input: unknown): OperationalSettings {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid settings payload');
  }
  const raw = input as Record<string, unknown>;
  const out: OperationalSettings = {};

  if (raw.discoveryIntervalSeconds !== undefined) {
    out.discoveryIntervalSeconds = assertInt(raw.discoveryIntervalSeconds, 'discoveryIntervalSeconds', 60, 86400);
  }
  if (raw.sendIntervalSeconds !== undefined) {
    out.sendIntervalSeconds = assertInt(raw.sendIntervalSeconds, 'sendIntervalSeconds', 1, 86400);
  }
  if (raw.globalDailyCap !== undefined) {
    out.globalDailyCap = assertInt(raw.globalDailyCap, 'globalDailyCap', 1, 500);
  }
  if (raw.brevoDailyCap !== undefined) {
    out.brevoDailyCap = assertInt(raw.brevoDailyCap, 'brevoDailyCap', 1, 500);
  }
  if (raw.smtpDailyCap !== undefined) {
    out.smtpDailyCap = assertInt(raw.smtpDailyCap, 'smtpDailyCap', 1, 500);
  }
  if (raw.senderDailyCap !== undefined) {
    out.senderDailyCap = assertInt(raw.senderDailyCap, 'senderDailyCap', 1, 500);
  }
  if (raw.llmResearchLimit !== undefined) {
    out.llmResearchLimit = assertInt(raw.llmResearchLimit, 'llmResearchLimit', 0, 1000);
  }
  if (raw.llmDraftLimit !== undefined) {
    out.llmDraftLimit = assertInt(raw.llmDraftLimit, 'llmDraftLimit', 0, 1000);
  }

  if (raw.osmCategory !== undefined) {
    const cat = String(raw.osmCategory).trim().toLowerCase();
    if (!cat || cat.length > 100 || !/^[a-z0-9_,\s-]+$/.test(cat)) {
      throw new Error('osmCategory must contain only letters, digits, underscores, hyphens, or commas');
    }
    out.osmCategory = cat;
  }
  if (raw.targetCity !== undefined) {
    const city = String(raw.targetCity).trim();
    if (city.length > 100 || !SAFE_TEXT.test(city)) {
      throw new Error('targetCity contains invalid characters');
    }
    out.targetCity = city;
  }
  if (raw.overpassBbox !== undefined) {
    const bbox = String(raw.overpassBbox).trim();
    if (bbox) {
      const parts = bbox.split(',').map((p) => Number(p.trim()));
      if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p))) {
        throw new Error('overpassBbox must be 4 comma-separated coordinates: south,west,north,east');
      }
      const [s, w, n, e] = parts;
      if (s >= n || w >= e || s < -90 || n > 90 || w < -180 || e > 180) {
        throw new Error('overpassBbox coordinates are out of range');
      }
      if (n - s > 1.0 || e - w > 1.0) {
        throw new Error('overpassBbox must span at most 1.0 degree on each axis');
      }
    }
    out.overpassBbox = bbox;
  }

  return out;
}

/** Build effective Config overlaying only approved non-secret operational settings. */
export function buildEffectiveConfig(overrides: OperationalSettings = {}): Config {
  const map: Record<string, string> = {};
  if (overrides.discoveryIntervalSeconds !== undefined) {
    map.WORKER_DISCOVERY_INTERVAL_SECONDS = String(overrides.discoveryIntervalSeconds);
  }
  if (overrides.sendIntervalSeconds !== undefined) {
    map.SEND_INTERVAL_SECONDS = String(overrides.sendIntervalSeconds);
  }
  if (overrides.globalDailyCap !== undefined) {
    map.DAILY_SEND_CAP = String(overrides.globalDailyCap);
  }
  if (overrides.brevoDailyCap !== undefined) {
    map.BREVO_DAILY_CAP = String(overrides.brevoDailyCap);
  }
  if (overrides.smtpDailyCap !== undefined) {
    map.SMTP_DAILY_CAP = String(overrides.smtpDailyCap);
  }
  if (overrides.senderDailyCap !== undefined) {
    map.DEFAULT_SENDER_DAILY_CAP = String(overrides.senderDailyCap);
  }
  if (overrides.osmCategory !== undefined) {
    map.OSM_CATEGORY = overrides.osmCategory;
  }
  if (overrides.targetCity !== undefined) {
    map.TARGET_CITY = overrides.targetCity;
  }
  if (overrides.overpassBbox !== undefined) {
    map.OVERPASS_BBOX = overrides.overpassBbox;
  }
  if (overrides.llmResearchLimit !== undefined) {
    map.LLM_RESEARCH_LIMIT = String(overrides.llmResearchLimit);
  }
  if (overrides.llmDraftLimit !== undefined) {
    map.LLM_DRAFT_LIMIT = String(overrides.llmDraftLimit);
  }
  return new Config(map);
}

export function describeSettings(effective: Config, overrides: OperationalSettings = {}) {
  const globalDailyCap = effective.num('DAILY_SEND_CAP', DEFAULT_GLOBAL_DAILY_CAP, 1, 500);
  const liveSend = effective.yes('LIVE_SEND');
  const autoSend = effective.yes('AUTO_SEND');
  const campaignApproved = effective.yes('CAMPAIGN_APPROVED');
  return {
    discoveryIntervalSeconds: effective.num('WORKER_DISCOVERY_INTERVAL_SECONDS', 900, 60, 86400),
    sendIntervalSeconds: effective.num('SEND_INTERVAL_SECONDS', DEFAULT_SEND_INTERVAL_SECONDS, 1, 86400),
    globalDailyCap,
    brevoDailyCap: effective.num('BREVO_DAILY_CAP', globalDailyCap, 1, 500),
    smtpDailyCap: effective.num('SMTP_DAILY_CAP', globalDailyCap, 1, 500),
    senderDailyCap: effective.num('DEFAULT_SENDER_DAILY_CAP', globalDailyCap, 1, 500),
    osmCategory: effective.get('OSM_CATEGORY', 'salon'),
    targetCity: effective.get('TARGET_CITY', ''),
    overpassBbox: effective.get('OVERPASS_BBOX', ''),
    llmResearchLimit: effective.num('LLM_RESEARCH_LIMIT', 5, 0, 1000),
    llmDraftLimit: effective.num('LLM_DRAFT_LIMIT', 15, 0, 1000),
    llmResearchMaxTokens: effective.num('LLM_RESEARCH_MAX_TOKENS', 400, 50, 2000),
    llmDraftMaxTokens: effective.num('LLM_DRAFT_MAX_TOKENS', 300, 50, 2000),
    // Read-only safeguard flags (controlled exclusively by server environment variables)
    safeguards: {
      whatsappEnabled: effective.yes('WHATSAPP_ENABLED'),
      liveSend,
      autoSend,
      campaignApproved,
      dryRunMode: !(liveSend && autoSend && campaignApproved),
      groqFallbackEnabled: effective.yes('GROQ_FALLBACK_ENABLED'),
      allowCloudAi: effective.yes('ALLOW_CLOUD_AI'),
      draftMode: effective.get('DRAFT_MODE', 'template'),
    },
    hasPersistedOverrides: Object.keys(overrides).length > 0,
  };
}
