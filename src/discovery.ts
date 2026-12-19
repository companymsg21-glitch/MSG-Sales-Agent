/** CSV parser & Overpass discovery with public contact extraction, caching, and rate limiting. */

import crypto from 'node:crypto';
import type { Config } from './config.js';
import { clean, type DB, emailOk, type LeadInput, normalizedPhone, nowIso } from './db.js';

export function parseCsv(text: string): LeadInput[] {
  const cleanText = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"' && cleanText[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleanText[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((values) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = values[idx] ?? '';
    });
    return obj as LeadInput;
  });
}

export const OSM_FILTERS: Record<string, string> = {
  salon: 'shop~"^(hairdresser|beauty)$"',
  bakery: 'shop="bakery"',
  clinic: 'amenity~"^(clinic|dentist|doctors)$"',
  restaurant: 'amenity="restaurant"',
  coaching: 'amenity~"^(school|language_school|college)$"',
};

function sanitizeWebsite(raw: string): string {
  const s = clean(raw, 500);
  if (!s) return '';
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    return u.toString();
  } catch {
    return '';
  }
}

export function extractValidEmail(raw: string): string {
  const candidate = clean(raw, 254).replace(/^mailto:/i, '').split(/[?;,]/)[0].trim().toLowerCase();
  return emailOk(candidate) ? candidate : '';
}

export function osmRows(
  data: { elements?: Array<{ type?: string; id?: number; tags?: Record<string, string> }> },
  city = '',
  category = '',
): LeadInput[] {
  const result: LeadInput[] = [];
  for (const e of data.elements ?? []) {
    const t = e.tags ?? {};
    if (!t.name || !e.type || !['node', 'way', 'relation'].includes(e.type) || typeof e.id !== 'number') {
      continue;
    }
    const sourceUrl = `https://www.openstreetmap.org/${e.type}/${Math.trunc(e.id)}`;
    const website = sanitizeWebsite(t.website || t['contact:website'] || t.url || '');
    const email = extractValidEmail(t.email || t['contact:email'] || '');
    const phone = normalizedPhone(t.phone || t['contact:phone'] || '');
    const evidenceParts = [
      website
        ? 'OpenStreetMap listing reports a website.'
        : 'No website is listed in this source; actual website status is unknown.',
    ];
    if (email) evidenceParts.push('Public email listed in OpenStreetMap tags.');
    if (phone) evidenceParts.push('Public phone listed in OpenStreetMap tags.');

    result.push({
      company: t.name,
      city: t['addr:city'] || city,
      category: t.shop || t.amenity || category,
      website,
      source_url: sourceUrl,
      signal: website ? 'website_listed' : 'website_unlisted',
      evidence: evidenceParts.join(' '),
      email,
      phone,
      email_source_url: email ? sourceUrl : '',
      email_evidence: email ? 'OpenStreetMap public email tag' : '',
    });
  }
  return result;
}

export interface OverpassOptions {
  overpassUrl?: string;
  bbox?: string;
  category?: string;
  city?: string;
  maxElements?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const lastOverpassCallByHost = new Map<string, number>();

export function parseCategories(raw: string): string[] {
  const cats = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (cats.length === 0) throw new Error('OSM_CATEGORY is required');
  for (const cat of cats) {
    if (!OSM_FILTERS[cat]) {
      throw new Error(`Unsupported category: ${cat}. Allowed: ${Object.keys(OSM_FILTERS).join(', ')}`);
    }
  }
  return [...new Set(cats)];
}

export function parseBbox(raw: string): [number, number, number, number] {
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error('OVERPASS_BBOX must be south,west,north,east');
  }
  const [s, w, n, e] = parts;
  if (!(-90 <= s && s < n && n <= 90 && -180 <= w && w < e && e <= 180 && n - s <= 1 && e - w <= 1)) {
    throw new Error('Use a bounded region (max 1 degree per dimension)');
  }
  return [s, w, n, e];
}

export function buildOverpassQuery(categories: string[], bbox: [number, number, number, number], maxElements = 100): string {
  const [s, w, n, e] = bbox;
  const bounded = Math.max(1, Math.min(100, Math.trunc(maxElements)));
  const clauses = categories.map((cat) => `nwr[${OSM_FILTERS[cat]}](${s},${w},${n},${e});`).join('');
  return `[out:json][timeout:25];(${clauses});out tags ${bounded};`;
}

export async function discoverOverpass(
  db: DB,
  c: Config,
  options: OverpassOptions = {},
): Promise<{ rows: LeadInput[]; cached: boolean; categories: string[]; bbox: string }> {
  const url = (options.overpassUrl ?? c.get('OVERPASS_URL')).trim();
  const bboxRaw = (options.bbox ?? c.get('OVERPASS_BBOX')).trim();
  const contactEmail = c.get('OSM_CONTACT_EMAIL', 'ops@msgsaathi.example');
  const categoryRaw = (options.category ?? c.get('OSM_CATEGORY', 'salon')).trim();
  const city = (options.city ?? c.get('OSM_CITY', '')).trim();
  const maxElements = options.maxElements ?? c.num('DISCOVERY_MAX_ELEMENTS', 100, 1, 100);
  const ttlMs = c.num('DISCOVERY_CACHE_TTL_SECONDS', 3600, 60, 86400) * 1000;
  const minIntervalMs = c.num('DISCOVERY_MIN_INTERVAL_MS', 1500, 0, 60000);
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  if (!url || !url.startsWith('https://')) {
    throw new Error('Authorized HTTPS OVERPASS_URL required');
  }
  const parsedUrl = new URL(url);
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('OVERPASS_URL must not contain credentials');
  }
  const bbox = parseBbox(bboxRaw);
  const categories = parseCategories(categoryRaw);

  const cacheKey = crypto
    .createHash('sha256')
    .update(JSON.stringify({ url: parsedUrl.origin + parsedUrl.pathname, bbox, categories, city, maxElements }))
    .digest('hex');

  const hit = db.discoveryCache.get(cacheKey);
  if (hit && hit.expires_at > Date.now()) {
    return { rows: hit.rows, cached: true, categories, bbox: bbox.join(',') };
  }

  // Respect source rate limit per Overpass host.
  const prev = lastOverpassCallByHost.get(parsedUrl.host) ?? 0;
  const waitMs = prev + minIntervalMs - Date.now();
  if (waitMs > 0) await sleepFn(waitMs);
  lastOverpassCallByHost.set(parsedUrl.host, Date.now());

  const query = buildOverpassQuery(categories, bbox, maxElements);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'User-Agent': `MSG-Saathi-Sales-Agent/1.3 (${contactEmail})`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({ data: query }).toString(),
    });
    if (!res.ok) {
      throw new Error(`Overpass HTTP ${res.status}`);
    }
    const raw = await res.text();
    if (raw.length > 3_000_000) {
      throw new Error('Source result exceeds safe size limit');
    }
    const parsed = JSON.parse(raw) as {
      elements?: Array<{ type?: string; id?: number; tags?: Record<string, string> }>;
    };
    const rows = osmRows(parsed, city, categories.length === 1 ? categories[0] : '');
    db.discoveryCache.set(cacheKey, {
      key: cacheKey,
      rows,
      created_at: nowIso(),
      expires_at: Date.now() + ttlMs,
    });
    return { rows, cached: false, categories, bbox: bbox.join(',') };
  } finally {
    clearTimeout(timer);
  }
}
