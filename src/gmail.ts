/**
 * Phase 09 — Centralized Gmail Reply-To inbox integration over HTTPS (Gmail API v1).
 * Uses minimum necessary read-only OAuth 2.0 scope (client-side token passed via Bearer header).
 * Never claims inbox integration is active without verified HTTP 200 authorization.
 * Matches incoming replies via In-Reply-To, References, Message-ID, and verified sender metadata.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.js';
import { type DB, nowIso } from './db.js';
import { sanitizeErrorMessage } from './llm.js';
import { recordReply } from './replies.js';

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'] as const;

export interface GmailPublicConfig {
  configured: boolean;
  firebaseConfig: Record<string, string> | null;
  scopes: readonly string[];
  replyToInbox: string;
}

export interface GmailSyncState {
  authorized: boolean;
  authorizedEmail: string;
  lastSyncAt: string | null;
  lastError: string;
  lastMatched: number;
  lastDuplicates: number;
  lastUnmatched: number;
}

export function createEmptyGmailState(): GmailSyncState {
  return {
    authorized: false,
    authorizedEmail: '',
    lastSyncAt: null,
    lastError: '',
    lastMatched: 0,
    lastDuplicates: 0,
    lastUnmatched: 0,
  };
}

export function loadGmailPublicConfig(cfg: Config, configPath = path.join(process.cwd(), 'firebase-applet-config.json')): GmailPublicConfig {
  let firebaseConfig: Record<string, string> | null = null;
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, string>;
      if (parsed.apiKey && parsed.authDomain && parsed.projectId) {
        firebaseConfig = {
          apiKey: parsed.apiKey,
          authDomain: parsed.authDomain,
          projectId: parsed.projectId,
          appId: parsed.appId ?? '',
          storageBucket: parsed.storageBucket ?? '',
          messagingSenderId: parsed.messagingSenderId ?? '',
        };
      }
    }
  } catch {
    firebaseConfig = null;
  }
  return {
    configured: Boolean(firebaseConfig),
    firebaseConfig,
    scopes: GMAIL_SCOPES,
    replyToInbox: cfg.get('GMAIL_REPLY_TO_INBOX', cfg.get('GLOBAL_REPLY_TO', cfg.get('REPLY_TO'))),
  };
}

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessagePayload {
  id?: string;
  threadId?: string;
  payload?: {
    headers?: GmailHeader[];
    mimeType?: string;
    body?: { data?: string };
    parts?: GmailPart[];
  };
}

function getHeader(headers: GmailHeader[] | undefined, name: string): string {
  const lower = name.toLowerCase();
  return String(headers?.find((h) => (h.name ?? '').toLowerCase() === lower)?.value ?? '').trim();
}

function extractEmailAddress(headerVal: string): string {
  const m = headerVal.match(/<([^<>]+@[^<>]+)>/);
  return (m ? m[1] : headerVal).trim().toLowerCase();
}

function decodeBase64Url(data: string): string {
  if (!data) return '';
  const norm = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(norm, 'base64').toString('utf-8');
}

function extractPlainText(part: GmailMessagePayload['payload'] | GmailPart | undefined): string {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return decodeBase64Url(part.body.data).trim();
  }
  if (Array.isArray(part.parts)) {
    for (const p of part.parts) {
      const txt = extractPlainText(p);
      if (txt) return txt;
    }
  }
  if (part.body?.data) {
    return decodeBase64Url(part.body.data)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

function normalizeMsgId(raw: string): string {
  return raw.trim().replace(/^<|>$/g, '').toLowerCase();
}

function matchLeadForGmailMessage(
  db: DB,
  headers: GmailHeader[] | undefined,
  fromEmail: string,
  expectedInbox: string,
): number | null {
  // Never process outbound emails sent by the Reply-To inbox itself.
  if (expectedInbox && fromEmail === expectedInbox.toLowerCase()) return null;

  const inReplyTo = normalizeMsgId(getHeader(headers, 'In-Reply-To'));
  const references = getHeader(headers, 'References')
    .split(/\s+/)
    .map(normalizeMsgId)
    .filter(Boolean);
  const candidateIds = new Set<string>([inReplyTo, ...references].filter(Boolean));

  // 1. Match by In-Reply-To / References against outbound message remote_id.
  if (candidateIds.size > 0) {
    for (const m of db.messages) {
      if (m.channel !== 'email' || !m.remote_id) continue;
      if (candidateIds.has(normalizeMsgId(m.remote_id))) {
        return m.lead_id;
      }
    }
  }

  // 2. Fallback: verified sender email matching a lead with a previously sent email message.
  if (fromEmail) {
    const lead = db.leads.find((l) => l.demo === 0 && l.email && l.email.toLowerCase() === fromEmail);
    if (lead && db.messages.some((m) => m.lead_id === lead.id && m.channel === 'email' && m.status === 'sent')) {
      return lead.id;
    }
  }

  return null;
}

export async function syncGmailReplies(
  db: DB,
  cfg: Config,
  accessToken: string,
  state: GmailSyncState,
  opts: { fetchFn?: typeof fetch; maxResults?: number } = {},
): Promise<GmailSyncState & { ok: boolean; error?: string }> {
  const token = accessToken.trim();
  if (!token) {
    state.authorized = false;
    state.lastError = 'Missing Gmail OAuth access token';
    return { ok: false, ...state, error: state.lastError };
  }
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const maxResults = Math.min(50, Math.max(1, opts.maxResults ?? 25));
  const expectedInbox = cfg.get('GMAIL_REPLY_TO_INBOX', cfg.get('GLOBAL_REPLY_TO', cfg.get('REPLY_TO')));

  async function apiGet(url: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = { error: { message: sanitizeErrorMessage(text, [token]) } };
      }
      return { status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    // 1. Verify active OAuth authorization against the centralized Gmail inbox profile.
    const profile = await apiGet('https://gmail.googleapis.com/gmail/v1/users/me/profile');
    if (profile.status < 200 || profile.status >= 300) {
      state.authorized = false;
      state.lastError = `Gmail authorization failed (HTTP ${profile.status})`;
      return { ok: false, ...state, error: state.lastError };
    }
    const emailAddress = String(profile.json.emailAddress ?? '').trim().toLowerCase();
    if (expectedInbox && emailAddress && emailAddress !== expectedInbox.trim().toLowerCase()) {
      state.authorized = false;
      state.lastError = `Authorized inbox (${emailAddress}) does not match configured Reply-To inbox (${expectedInbox})`;
      return { ok: false, ...state, error: state.lastError };
    }

    state.authorized = true;
    state.authorizedEmail = emailAddress;

    // 2. Fetch recent inbox messages (read-only).
    const q = encodeURIComponent('in:inbox newer_than:14d');
    const list = await apiGet(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=${maxResults}`);
    if (list.status < 200 || list.status >= 300) {
      state.lastError = `Gmail message list failed (HTTP ${list.status})`;
      return { ok: false, ...state, error: state.lastError };
    }

    const msgRefs = Array.isArray(list.json.messages) ? (list.json.messages as Array<{ id?: string }>) : [];
    let matched = 0;
    let duplicates = 0;
    let unmatched = 0;

    for (const ref of msgRefs) {
      const id = String(ref.id ?? '').trim();
      if (!id) continue;
      const extKey = `gmail:${id}`;
      if (db.replies.some((r) => r.external_id === extKey)) {
        duplicates += 1;
        continue;
      }
      const full = await apiGet(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`);
      if (full.status < 200 || full.status >= 300) continue;

      const payload = full.json as unknown as GmailMessagePayload;
      const headers = payload.payload?.headers;
      const rfcMsgId = normalizeMsgId(getHeader(headers, 'Message-ID'));
      if (rfcMsgId && db.replies.some((r) => r.external_id === `rfc:${rfcMsgId}`)) {
        duplicates += 1;
        continue;
      }
      const fromEmail = extractEmailAddress(getHeader(headers, 'From'));
      const leadId = matchLeadForGmailMessage(db, headers, fromEmail, expectedInbox || emailAddress);
      if (leadId === null) {
        unmatched += 1;
        continue;
      }
      const bodyText = extractPlainText(payload.payload).slice(0, 4000);
      if (!bodyText) continue;

      const out = recordReply(db, cfg, leadId, 'email', bodyText, extKey);
      if (out.recorded) {
        matched += 1;
        if (rfcMsgId) db.audit('gmail_reply_matched', `msg=${rfcMsgId.slice(0, 80)} intent=${out.intent}`, leadId);
      } else {
        duplicates += 1;
      }
    }

    state.lastSyncAt = nowIso();
    state.lastError = '';
    state.lastMatched = matched;
    state.lastDuplicates = duplicates;
    state.lastUnmatched = unmatched;
    return { ok: true, ...state };
  } catch (err) {
    state.lastError = sanitizeErrorMessage(err, [token]);
    return { ok: false, ...state, error: state.lastError };
  }
}
