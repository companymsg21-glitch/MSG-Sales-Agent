import assert from 'node:assert/strict';
import test from 'node:test';
import { Config } from '../src/config.js';
import { DB } from '../src/db.js';
import { buildOverpassQuery, discoverOverpass, osmRows, parseBbox, parseCategories } from '../src/discovery.js';
import { enrichMissingEmails, extractPublicEmails, validatePublicUrl } from '../src/enrichment.js';
import type { LlmTransport } from '../src/llm.js';
import { runCycle } from '../src/pipeline.js';
import { computeMetrics } from '../src/report.js';

test('osmRows extracts public email/phone/website, validates email, and preserves source URL', () => {
  const rows = osmRows(
    {
      elements: [
        {
          type: 'node',
          id: 42,
          tags: {
            name: 'Glow Salon',
            shop: 'hairdresser',
            'addr:city': 'Patna',
            'contact:website': 'https://glowsalon.example.in',
            'contact:email': 'MAILTO:Hello@GlowSalon.in',
            'contact:phone': '+91 98765 43210',
          },
        },
        {
          type: 'way',
          id: 99,
          tags: {
            name: 'Corner Bakery',
            shop: 'bakery',
            email: 'not-an-email',
          },
        },
      ],
    },
    'Fallback City',
    'salon',
  );

  assert.equal(rows.length, 2);
  assert.equal(rows[0].email, 'hello@glowsalon.in');
  assert.equal(rows[0].phone, '+919876543210');
  assert.equal(rows[0].website, 'https://glowsalon.example.in/');
  assert.equal(rows[0].source_url, 'https://www.openstreetmap.org/node/42');
  assert.equal(rows[0].email_source_url, 'https://www.openstreetmap.org/node/42');

  assert.equal(rows[1].email, '');
  assert.equal(rows[1].city, 'Fallback City');
  assert.equal(rows[1].signal, 'website_unlisted');
  assert.ok(rows[1].evidence?.includes('actual website status is unknown'));
});

test('Overpass discovery supports configurable categories/bbox, caches results, and rejects unbounded queries', async () => {
  assert.deepEqual(parseCategories('salon, bakery, salon'), ['salon', 'bakery']);
  assert.throws(() => parseCategories('crypto'));
  assert.throws(() => parseBbox('20,80,25,85')); // > 1 degree

  const q = buildOverpassQuery(['salon', 'bakery'], [25.5, 85.0, 25.7, 85.2], 50);
  assert.ok(q.includes('shop~"^(hairdresser|beauty)$"'));
  assert.ok(q.includes('shop="bakery"'));
  assert.ok(q.includes('out tags 50;'));

  const db = new DB();
  const c = new Config({
    OVERPASS_URL: 'https://overpass.example.org/api/interpreter',
    OVERPASS_BBOX: '25.5,85.0,25.7,85.2',
    OSM_CATEGORY: 'salon,bakery',
    OSM_CITY: 'Patna',
    DISCOVERY_MIN_INTERVAL_MS: '0',
    DISCOVERY_CACHE_TTL_SECONDS: '3600',
  });

  let calls = 0;
  const mockFetch = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        elements: [
          { type: 'node', id: 1, tags: { name: 'Alpha Salon', shop: 'beauty', email: 'info@alphasalon.in' } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const r1 = await discoverOverpass(db, c, { fetchFn: mockFetch, sleepFn: async () => {} });
  assert.equal(r1.cached, false);
  assert.equal(r1.rows.length, 1);
  assert.equal(calls, 1);

  const r2 = await discoverOverpass(db, c, { fetchFn: mockFetch, sleepFn: async () => {} });
  assert.equal(r2.cached, true);
  assert.equal(calls, 1, 'cached Overpass discovery must not repeat HTTP request');
});

test('deduplicates businesses and normalized email addresses without dropping existing records', () => {
  const db = new DB();
  const first = db.add({
    company: 'Alpha Salon',
    city: 'Patna',
    category: 'salon',
    email: 'Contact@AlphaSalon.in',
    source_url: 'https://www.openstreetmap.org/node/1',
    signal: 'website_listed',
    evidence: 'OSM listing',
  });
  db.consent(first.id!, 'email', 'Verified opt-in 2026-12-18 scope: email demo');

  const dupEmail = db.add({
    company: 'Alpha Salon Branch 2',
    city: 'Gaya',
    category: 'salon',
    email: 'contact@alphasalon.in',
    phone: '+919876543210',
    source_url: 'https://www.openstreetmap.org/node/2',
  });

  assert.equal(dupEmail.isNew, false);
  assert.equal(dupEmail.id, first.id);
  assert.equal(db.leads.length, 1);
  assert.equal(db.getLead(first.id!)?.phone, '+919876543210');
  assert.ok(db.getLead(first.id!)?.consent_email);
  assert.ok(db.events.some((e) => e.kind === 'dedup_email'));
});

test('public email enrichment respects robots.txt, validates URLs/emails, preserves source URL, and caches', async () => {
  assert.throws(() => validatePublicUrl('http://127.0.0.1/admin'));
  assert.throws(() => validatePublicUrl('http://192.168.1.1/'));
  assert.throws(() => validatePublicUrl('ftp://salon.in/file'));

  const emails = extractPublicEmails(
    '<a href="mailto:owner@realsalon.in">Mail</a> logo@2x.png fake@example.com info@realsalon.in',
  );
  assert.deepEqual(emails, ['owner@realsalon.in', 'info@realsalon.in']);

  const db = new DB();
  const c = new Config({ ENRICH_MIN_INTERVAL_MS: '0', ENRICH_LIMIT: '5' });
  const allowed = db.add({
    company: 'Real Salon',
    city: 'Patna',
    category: 'salon',
    website: 'https://realsalon.in/',
    source_url: 'https://www.openstreetmap.org/node/10',
    signal: 'website_listed',
    evidence: 'OSM listing reports a website.',
  });
  const blocked = db.add({
    company: 'Private Clinic',
    city: 'Patna',
    category: 'clinic',
    website: 'https://blockedclinic.in/',
    source_url: 'https://www.openstreetmap.org/node/11',
    signal: 'website_listed',
    evidence: 'OSM listing reports a website.',
  });

  let fetches = 0;
  const mockFetch = (async (input: string | URL | Request) => {
    fetches += 1;
    const url = String(input);
    if (url === 'https://realsalon.in/robots.txt') return new Response('', { status: 404 });
    if (url === 'https://realsalon.in/') {
      return new Response('<html><body>Contact: <a href="mailto:desk@realsalon.in">Email</a></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (url === 'https://blockedclinic.in/robots.txt') {
      return new Response('User-agent: *\nDisallow: /', { status: 200 });
    }
    return new Response('forbidden', { status: 403 });
  }) as typeof fetch;

  const out1 = await enrichMissingEmails(db, c, { fetchFn: mockFetch, sleepFn: async () => {} });
  assert.equal(out1.enriched, 1);
  assert.equal(out1.skipped, 1);
  assert.equal(db.getLead(allowed.id!)?.email, 'desk@realsalon.in');
  assert.equal(db.getLead(allowed.id!)?.email_source_url, 'https://realsalon.in/');
  assert.equal(db.getLead(blocked.id!)?.email, '');

  const prevFetches = fetches;
  const out2 = await enrichMissingEmails(db, c, { fetchFn: mockFetch, sleepFn: async () => {} });
  assert.equal(out2.cached, 1);
  assert.equal(fetches, prevFetches, 'cached enrichment attempts must not re-fetch');
});

test('pipeline qualifies deterministically before AI and reports discovered/qualified/contactable/authorized separately', async () => {
  const db = new DB();
  const c = new Config({
    DISCOVERY_PROVIDER: 'overpass',
    OVERPASS_URL: 'https://overpass.example.org/api/interpreter',
    OVERPASS_BBOX: '25.5,85.0,25.7,85.2',
    OSM_CATEGORY: 'salon',
    DISCOVERY_MIN_INTERVAL_MS: '0',
    ENRICH_EMAILS: 'false',
    ALLOW_CLOUD_AI: 'true',
    AI_RESEARCH: 'true',
    DRAFT_MODE: 'template',
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-key',
    LLM_RESEARCH_LIMIT: '5',
    LLM_DRAFT_LIMIT: '5',
  });

  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        elements: [
          {
            type: 'node',
            id: 201,
            tags: { name: 'Fit Salon', shop: 'hairdresser', 'addr:city': 'Patna', email: 'fit@salon.in' },
          },
          {
            type: 'node',
            id: 202,
            tags: { name: 'Unrelated Hardware', shop: 'hardware' },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  let aiCalls = 0;
  const transport: LlmTransport = {
    async callGemini() {
      aiCalls += 1;
      return 'OBSERVED: salon\nHYPOTHESIS: verify site\nNEXT QUESTION: interested?';
    },
    async callGroq() {
      throw new Error('unused');
    },
  };

  const out = await runCycle(db, c, { discover: true, fetchFn: mockFetch, transport });
  assert.equal(out.discovered, 2);
  assert.equal(out.qualified_new_real, 1);
  assert.equal(aiCalls, 1, 'AI must only run on deterministically qualified leads');

  const fitLead = db.leads.find((l) => l.company === 'Fit Salon')!;
  const beforeConsent = computeMetrics(db, c);
  assert.equal(beforeConsent.discovered_leads, 2);
  assert.equal(beforeConsent.qualified_leads, 1);
  assert.equal(beforeConsent.contactable_leads, 1);
  assert.equal(beforeConsent.authorized_leads, 0);

  db.consent(fitLead.id, 'email', 'Opt-in verified 2026-12-18 scope: email demo');
  const afterConsent = computeMetrics(db, c);
  assert.equal(afterConsent.authorized_leads, 1);
});
