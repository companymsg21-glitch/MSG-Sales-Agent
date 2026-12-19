/**
 * Phase 06 — Lightweight server-side admin authentication & session management.
 * - Prefers process.env.ADMIN_PASSWORD (always overrides claimed fallback hash).
 * - If ADMIN_PASSWORD is unset and no hash is persisted yet, supports one-time first-run setup
 *   storing a scrypt hash (never plaintext) inside state.json.
 * - Issues random opaque Bearer tokens kept strictly in server memory (client keeps in JS memory only).
 */
import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { Config } from './config.js';
import type { DB } from './db.js';

export interface AdminAuthRecord {
  salt: string;
  hash: string;
  created_at: string;
}

interface SessionEntry {
  token: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 32;

export function hashPassword(password: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString('hex'), hash: derived.toString('hex') };
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function safeEqualText(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export class AdminAuth {
  private sessions = new Map<string, SessionEntry>();
  private getConfig: () => Config;
  private db: DB;
  private onPersist: () => void;

  constructor(db: DB, getConfig: () => Config, onPersist: () => void) {
    this.db = db;
    this.getConfig = getConfig;
    this.onPersist = onPersist;
  }

  private envPassword(): string {
    return this.getConfig().get('ADMIN_PASSWORD');
  }

  source(): 'env' | 'setup' | 'none' {
    if (this.envPassword()) return 'env';
    if (this.db.adminAuth?.hash && this.db.adminAuth?.salt) return 'setup';
    return 'none';
  }

  status(req?: Request): {
    configured: boolean;
    needsSetup: boolean;
    authenticated: boolean;
    source: 'env' | 'setup' | 'none';
  } {
    const src = this.source();
    return {
      configured: src !== 'none',
      needsSetup: src === 'none',
      authenticated: req ? this.verifyRequest(req) : false,
      source: src,
    };
  }

  setup(password: string): { ok: boolean; token?: string; error?: string } {
    if (this.source() !== 'none') {
      return { ok: false, error: 'Admin password is already configured' };
    }
    const cleanPw = String(password ?? '');
    if (cleanPw.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters' };
    }
    const { salt, hash } = hashPassword(cleanPw);
    this.db.adminAuth = {
      salt,
      hash,
      created_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    };
    this.db.audit('admin_setup', 'Initial admin password configured');
    this.onPersist();
    return { ok: true, token: this.issueToken() };
  }

  login(password: string): { ok: boolean; token?: string; error?: string } {
    const src = this.source();
    if (src === 'none') {
      return { ok: false, error: 'Admin password not set yet; complete first-run setup' };
    }
    const candidate = String(password ?? '');
    let valid = false;
    if (src === 'env') {
      valid = safeEqualText(candidate, this.envPassword());
    } else if (this.db.adminAuth) {
      const derived = hashPassword(candidate, this.db.adminAuth.salt);
      valid = safeEqualHex(derived.hash, this.db.adminAuth.hash);
    }
    if (!valid) {
      return { ok: false, error: 'Invalid password' };
    }
    return { ok: true, token: this.issueToken() };
  }

  issueToken(): string {
    this.prune();
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest) this.sessions.delete(oldest);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions.set(token, { token, createdAt: now, expiresAt: now + SESSION_TTL_MS });
    return token;
  }

  logout(req: Request): void {
    const token = extractBearer(req);
    if (token) this.sessions.delete(token);
  }

  verifyRequest(req: Request): boolean {
    const token = extractBearer(req);
    if (!token) return false;
    const entry = this.sessions.get(token);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.verifyRequest(req)) {
      res.status(401).json({
        error: this.source() === 'none' ? 'Admin setup required' : 'Authentication required',
        needsSetup: this.source() === 'none',
      });
      return;
    }
    next();
  };

  private prune(): void {
    const now = Date.now();
    for (const [k, v] of this.sessions) {
      if (now > v.expiresAt) this.sessions.delete(k);
    }
  }
}

export function extractBearer(req: Request): string {
  const auth = String(req.headers.authorization ?? '');
  if (!auth.startsWith('Bearer ')) return '';
  return auth.slice(7).trim();
}
