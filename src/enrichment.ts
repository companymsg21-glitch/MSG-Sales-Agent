/**
 * Permitted public business email enrichment (Phase 02):
 * - Zero AI calls, zero heavy dependencies.
 * - Strict public HTTP(S) URL checks (blocks private/loopback/link-local literals).
 * - Checks robots.txt before fetching the public landing page.
 * - Validates email syntax strictly and preserves exact source URL provenance.
 * - Caches attempts to avoid repeated requests and respects rate limiting.
 */
import net from 'node:net';
import type { Config } from './config.js';
import { type DB, emailOk, type Lead, nowIso } from './db.js';

const UA = 'MSG-Saathi-Sales-Agent/1.3';
const BLOCKED_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.invalid',
  'domain.com',
  'sentry.io',
  'wixpress.com',
  'localhost',
]);
const ASSET_EXT_RE = /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|map)$/i;
const MAILTO_RE = /mailto:([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})/gi;
const TEXT_EMAIL_RE = /\b([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})\b/g;

function isPrivateIp(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '');
  const ipType = net.isIP(bare);
  if (ipType === 4) {
    const [a, b] = bare.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (ipType === 6) {
    const lower = bare.toLowerCase();
    return lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd');
  }
  return false;
}

export function validatePublicUrl(rawUrl: string): URL {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Only public HTTP(S) URLs are allowed');
  }
  if (u.username || u.password) throw new Error('Credentials in URL refused');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Nonstandard port refused');
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || isPrivateIp(host)) {
    throw new Error('Nonpublic host refused');
  }
  return u;
}

/** Deterministic extraction of valid public business emails from HTML without inventing any address. */
export function extractPublicEmails(html: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (raw: string) => {
    const email = raw.trim().toLowerCase();
    if (!emailOk(email) || email.length > 254) return;
    if (ASSET_EXT_RE.test(email)) return;
    const domain = email.split('@')[1] ?? '';
    if (!domain || BLOCKED_DOMAINS.has(domain) || domain.endsWith('.invalid')) return;
    if (!seen.has(email)) {
      seen.add(email);
      found.push(email);
    }
  };

  for (const m of html.matchAll(MAILTO_RE)) addCandidate(m[1]);
  const textOnly = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  for (const m of textOnly.matchAll(TEXT_EMAIL_RE)) addCandidate(m[1]);
  return found;
}

function robotsAllows(robotsTxt: string, path: string): boolean {
  let applies = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      applies = val === '*' || val.toLowerCase().includes('msg-saathi');
    } else if (applies && key === 'disallow' && val) {
      if (val === '/' || path.startsWith(val)) return false;
    }
  }
  return true;
}

const lastHostFetch = new Map<string, number>();

export interface EnrichOptions {
  limit?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

export async function enrichMissingEmails(
  db: DB,
  c: Config,
  options: EnrichOptions = {},
): Promise<{ attempted: number; enriched: number; skipped: number; cached: number }> {
  const limit = Math.max(1, Math.min(20, options.limit ?? c.num('ENRICH_LIMIT', 5, 1, 20)));
  const minIntervalMs = c.num('ENRICH_MIN_INTERVAL_MS', 1000, 0, 30000);
  const ttlMs = c.num('ENRICH_CACHE_TTL_SECONDS', 86400, 60, 604800) * 1000;
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  let attempted = 0;
  let enriched = 0;
  let skipped = 0;
  let cached = 0;

  const targets: Lead[] = db.leads
    .filter((l) => l.demo === 0 && l.suppression === 0 && !l.email && Boolean(l.website))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, limit);

  for (const lead of targets) {
    let url: URL;
    try {
      url = validatePublicUrl(lead.website);
    } catch {
      skipped += 1;
      continue;
    }

    const cacheKey = url.toString();
    const hit = db.enrichmentCache.get(cacheKey);
    if (hit && hit.expires_at > Date.now()) {
      cached += 1;
      if (hit.email) {
        const duplicate = db.leads.some((x) => x.demo === 0 && x.id !== lead.id && x.email === hit.email);
        if (!duplicate) {
          lead.email = hit.email;
          lead.email_source_url = cacheKey;
          lead.email_evidence = hit.evidence;
          lead.updated_at = nowIso();
          enriched += 1;
        }
      }
      continue;
    }

    attempted += 1;
    const prev = lastHostFetch.get(url.host) ?? 0;
    const waitMs = prev + minIntervalMs - Date.now();
    if (waitMs > 0) await sleepFn(waitMs);
    lastHostFetch.set(url.host, Date.now());

    let foundEmail = '';
    let evidence = '';
    try {
      // Check robots.txt first.
      const robotsUrl = `${url.origin}/robots.txt`;
      const robotsRes = await fetchFn(robotsUrl, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(8000),
      });
      if (robotsRes.ok) {
        const robotsTxt = (await robotsRes.text()).slice(0, 100_000);
        if (!robotsAllows(robotsTxt, url.pathname || '/')) {
          evidence = 'Site robots.txt disallows enrichment; skipped';
          db.enrichmentCache.set(cacheKey, {
            url: cacheKey,
            email: '',
            evidence,
            created_at: nowIso(),
            expires_at: Date.now() + ttlMs,
          });
          skipped += 1;
          continue;
        }
      } else if (robotsRes.status !== 404 && robotsRes.status !== 410) {
        skipped += 1;
        continue;
      }

      const pageRes = await fetchFn(cacheKey, {
        headers: { 'User-Agent': UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(8000),
      });
      if (!pageRes.ok) {
        evidence = `HTTP ${pageRes.status} observed once; no email extracted`;
      } else {
        const ct = (pageRes.headers.get('content-type') ?? '').toLowerCase();
        if (ct && !ct.includes('html')) {
          evidence = 'Non-HTML response; no email extracted';
        } else {
          const html = (await pageRes.text()).slice(0, 200_000);
          const emails = extractPublicEmails(html);
          if (emails.length > 0) {
            foundEmail = emails[0];
            evidence = `Public email extracted from business website (${cacheKey})`;
          } else {
            evidence = 'No valid public email observed on sampled page';
          }
        }
      }
    } catch {
      evidence = 'Public website fetch did not complete; no email invented';
    }

    db.enrichmentCache.set(cacheKey, {
      url: cacheKey,
      email: foundEmail,
      evidence,
      created_at: nowIso(),
      expires_at: Date.now() + ttlMs,
    });

    if (foundEmail) {
      const duplicate = db.leads.some((x) => x.demo === 0 && x.id !== lead.id && x.email === foundEmail);
      if (duplicate) {
        db.audit('dedup_email', `Enriched email already assigned to another lead (${cacheKey})`, lead.id);
        skipped += 1;
      } else {
        lead.email = foundEmail;
        lead.email_source_url = cacheKey;
        lead.email_evidence = evidence;
        lead.updated_at = nowIso();
        db.audit('email_enriched', evidence, lead.id);
        enriched += 1;
      }
    }
  }

  return { attempted, enriched, skipped, cached };
}
