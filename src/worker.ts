/**
 * Phase 04 — Persistent lightweight background worker:
 * - States: STOPPED, RUNNING, PAUSED, ERROR
 * - Independent of dashboard browser tab while server runs.
 * - Separate discovery (900s), research (900s), drafting (600s), and delivery (300s) schedules.
 * - Single-instance mutex; zero overlapping cycles.
 * - Quota-aware waiting until UTC midnight reset; never rotates accounts.
 * - Bounded exponential backoff for temporary network failures; never retries uncertain sends.
 * - Safe restart recovery converting any interrupted `sending` messages to `uncertain`.
 */
import crypto from 'node:crypto';
import type { Config } from './config.js';
import { type DB, nowIso } from './db.js';
import { discoverOverpass, type OverpassOptions } from './discovery.js';
import { Model, type LlmTransport, sanitizeErrorMessage } from './llm.js';
import { dispatchMessages, draftForLead, scheduleFollowups, autoApproveTemplates } from './messaging.js';
import { qualifyLeads } from './pipeline.js';
import { SmtpRouter, type SmtpTransport } from './router.js';

export type WorkerState = 'STOPPED' | 'RUNNING' | 'PAUSED' | 'ERROR';
export type WorkerTaskName = 'discovery' | 'research' | 'drafting' | 'delivery';

export interface TaskSchedule {
  intervalSeconds: number;
  lastRunAt: string | null;
  nextRunAt: number; // epoch ms
  failures: number;
  backoffUntil: number | null;
  lastResult: string;
}

export interface WorkerLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  task: string;
  message: string;
}

export interface WorkerOptions {
  getConfig: () => Config;
  stateFile?: string;
  nowFn?: () => number;
  overpass?: OverpassOptions;
  llmTransport?: LlmTransport;
  smtpTransport?: SmtpTransport;
  tickPollMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

const MAX_LOGS = 100;
const TASK_ORDER: WorkerTaskName[] = ['discovery', 'research', 'drafting', 'delivery'];

export function nextUtcMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function computeBackoffMs(failures: number, baseMs = 30_000, maxMs = 1_800_000): number {
  const exp = Math.max(0, failures - 1);
  return Math.min(maxMs, baseMs * Math.pow(2, exp));
}

function isTransientError(msg: string): boolean {
  return /timeout|timed.?out|ECONNRESET|ETIMEDOUT|ENOTFOUND|network|fetch failed|HTTP\s+(429|500|502|503|504)|421|450|451/i.test(
    msg,
  );
}

export class BackgroundWorker {
  readonly instanceId = crypto.randomBytes(6).toString('hex');
  private db: DB;
  private options: WorkerOptions;
  private nowFn: () => number;
  private tickPollMs: number;
  private baseBackoffMs: number;
  private maxBackoffMs: number;

  state: WorkerState = 'STOPPED';
  startedAt: number | null = null;
  stoppedAt: string | null = null;
  lastActivityAt: string | null = null;
  lastError: string | null = null;
  inFlightTask: WorkerTaskName | null = null;
  schedules: Record<WorkerTaskName, TaskSchedule>;
  logs: WorkerLogEntry[] = [];

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightPromise: Promise<void> | null = null;
  private abortDispatch = false;

  constructor(db: DB, options: WorkerOptions) {
    this.db = db;
    this.options = options;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.tickPollMs = options.tickPollMs ?? 1000;
    this.baseBackoffMs = options.baseBackoffMs ?? 30_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 1_800_000;
    this.schedules = this.defaultSchedules();
    this.restoreFromSnapshot();
  }

  private defaultSchedules(): Record<WorkerTaskName, TaskSchedule> {
    const cfg = this.options.getConfig();
    const now = this.nowFn();
    const discoverySec = cfg.num('WORKER_DISCOVERY_INTERVAL_SECONDS', 900, 10, 86400);
    const researchSec = cfg.num('WORKER_RESEARCH_INTERVAL_SECONDS', 900, 10, 86400);
    const draftingSec = cfg.num('WORKER_DRAFTING_INTERVAL_SECONDS', 600, 10, 86400);
    const deliverySec = Math.max(1, cfg.num('SEND_INTERVAL_SECONDS', 300, 0, 86400));
    return {
      discovery: { intervalSeconds: discoverySec, lastRunAt: null, nextRunAt: now, failures: 0, backoffUntil: null, lastResult: 'idle' },
      research: { intervalSeconds: researchSec, lastRunAt: null, nextRunAt: now, failures: 0, backoffUntil: null, lastResult: 'idle' },
      drafting: { intervalSeconds: draftingSec, lastRunAt: null, nextRunAt: now, failures: 0, backoffUntil: null, lastResult: 'idle' },
      delivery: { intervalSeconds: deliverySec, lastRunAt: null, nextRunAt: now, failures: 0, backoffUntil: null, lastResult: 'idle' },
    };
  }

  private secrets(): string[] {
    const cfg = this.options.getConfig();
    return [
      cfg.get('GEMINI_API_KEY'),
      cfg.get('GROQ_API_KEY'),
      cfg.get('COMPATIBLE_API_KEY'),
      cfg.get('SMTP_PASSWORD'),
      cfg.get('IMAP_PASSWORD'),
      cfg.get('WA_ACCESS_TOKEN'),
    ].filter(Boolean);
  }

  private log(level: WorkerLogEntry['level'], task: string, message: string): void {
    const cleanMsg = sanitizeErrorMessage(message, this.secrets());
    const ts = new Date(this.nowFn()).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    this.lastActivityAt = ts;
    this.logs.push({ ts, level, task, message: cleanMsg });
    if (this.logs.length > MAX_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_LOGS);
    }
  }

  private persist(): void {
    this.db.workerSnapshot = {
      instanceId: this.instanceId,
      state: this.state,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      lastActivityAt: this.lastActivityAt,
      lastError: this.lastError,
      schedules: this.schedules,
      logs: this.logs,
    };
    if (this.options.stateFile) {
      try {
        this.db.saveState(this.options.stateFile);
      } catch (err) {
        this.log('warn', 'persist', `State save failed: ${err instanceof Error ? err.message : 'unknown'}`);
      }
    }
  }

  private previousState: WorkerState | null = null;

  private restoreFromSnapshot(): void {
    // Safe restart recovery: any message stuck in `sending` becomes `uncertain` (never auto-retried).
    let recoveredUncertain = 0;
    for (const m of this.db.messages) {
      if (m.status === 'sending') {
        m.status = 'uncertain';
        m.error = 'Interrupted during previous run; verify manually before retry';
        this.db.audit('send_needs_reconciliation', m.error, m.lead_id);
        recoveredUncertain += 1;
      }
    }
    if (recoveredUncertain > 0) {
      this.log('warn', 'recovery', `Marked ${recoveredUncertain} interrupted sending message(s) as uncertain`);
    }

    const snap = this.db.workerSnapshot as Partial<{
      state: WorkerState;
      startedAt: number | null;
      stoppedAt: string | null;
      lastActivityAt: string | null;
      lastError: string | null;
      schedules: Partial<Record<WorkerTaskName, Partial<TaskSchedule>>>;
      logs: WorkerLogEntry[];
    }> | null;
    if (snap) {
      this.previousState = snap.state ?? null;
      if (snap.lastActivityAt) this.lastActivityAt = snap.lastActivityAt;
      if (snap.stoppedAt) this.stoppedAt = snap.stoppedAt;
      if (snap.lastError) this.lastError = snap.lastError;
      if (Array.isArray(snap.logs)) this.logs = snap.logs.slice(-MAX_LOGS);
      if (snap.schedules) {
        for (const name of TASK_ORDER) {
          const s = snap.schedules[name];
          if (s) {
            this.schedules[name] = { ...this.schedules[name], ...s };
          }
        }
      }
      if (snap.state === 'PAUSED' || snap.state === 'ERROR') {
        this.state = snap.state;
      }
    }
    if (recoveredUncertain > 0) this.persist();
  }

  /** Recover and resume if previous state was RUNNING (never starts duplicate instance). */
  recoverOnStartup(autoResume = false): void {
    const prev = this.previousState ?? (this.db.workerSnapshot as { state?: WorkerState } | null)?.state;
    if (prev === 'RUNNING' && autoResume) {
      this.log('info', 'recovery', 'Auto-resuming worker after restart');
      this.start();
    }
  }

  /** Apply updated validated schedule intervals without spawning a second worker instance. */
  applyScheduleIntervals(cfg: Config): void {
    this.schedules.discovery.intervalSeconds = cfg.num('WORKER_DISCOVERY_INTERVAL_SECONDS', 900, 10, 86400);
    this.schedules.research.intervalSeconds = cfg.num('WORKER_RESEARCH_INTERVAL_SECONDS', 900, 10, 86400);
    this.schedules.drafting.intervalSeconds = cfg.num('WORKER_DRAFTING_INTERVAL_SECONDS', 600, 10, 86400);
    this.schedules.delivery.intervalSeconds = Math.max(1, cfg.num('SEND_INTERVAL_SECONDS', 300, 0, 86400));
    this.log(
      'info',
      'settings',
      `Updated intervals: discovery=${this.schedules.discovery.intervalSeconds}s delivery=${this.schedules.delivery.intervalSeconds}s`,
    );
    this.persist();
  }

  start(): { state: WorkerState; alreadyRunning: boolean } {
    if (this.state === 'RUNNING' && this.timer !== null) {
      return { state: this.state, alreadyRunning: true };
    }
    this.abortDispatch = false;
    this.state = 'RUNNING';
    this.startedAt = this.nowFn();
    this.stoppedAt = null;
    this.lastError = null;
    this.log('info', 'lifecycle', `Worker started (instance=${this.instanceId})`);
    this.persist();
    this.scheduleNextTick();
    return { state: this.state, alreadyRunning: false };
  }

  pause(): { state: WorkerState } {
    if (this.state === 'STOPPED') return { state: this.state };
    this.abortDispatch = true;
    this.state = 'PAUSED';
    this.clearTimer();
    this.log('info', 'lifecycle', 'Worker paused; new dispatches halted immediately');
    this.persist();
    return { state: this.state };
  }

  resume(): { state: WorkerState } {
    if (this.state === 'RUNNING' && this.timer !== null) return { state: this.state };
    this.abortDispatch = false;
    this.state = 'RUNNING';
    if (this.startedAt === null) this.startedAt = this.nowFn();
    this.lastError = null;
    this.log('info', 'lifecycle', 'Worker resumed');
    this.persist();
    this.scheduleNextTick();
    return { state: this.state };
  }

  async stop(): Promise<{ state: WorkerState }> {
    this.abortDispatch = true;
    this.clearTimer();
    if (this.inFlightPromise) {
      await this.inFlightPromise;
    }
    this.state = 'STOPPED';
    this.stoppedAt = new Date(this.nowFn()).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    this.startedAt = null;
    this.log('info', 'lifecycle', 'Worker stopped gracefully');
    this.persist();
    return { state: this.state };
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNextTick(): void {
    this.clearTimer();
    if (this.state !== 'RUNNING') return;
    this.timer = setTimeout(() => {
      void this.tick().finally(() => {
        if (this.state === 'RUNNING') this.scheduleNextTick();
      });
    }, this.tickPollMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  /** Run at most one due task; never overlaps concurrent cycles. */
  async tick(): Promise<{ ran: WorkerTaskName | null; skippedReason?: string }> {
    if (this.state !== 'RUNNING') return { ran: null, skippedReason: `state=${this.state}` };
    if (this.inFlightTask !== null || this.inFlightPromise !== null) {
      return { ran: null, skippedReason: `busy:${this.inFlightTask}` };
    }

    const now = this.nowFn();
    const due = TASK_ORDER.find((name) => {
      const s = this.schedules[name];
      if (s.backoffUntil !== null && now < s.backoffUntil) return false;
      return now >= s.nextRunAt;
    });
    if (!due) return { ran: null, skippedReason: 'none_due' };

    this.inFlightTask = due;
    const p = this.executeTask(due, now)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = sanitizeErrorMessage(msg, this.secrets());
        this.state = 'ERROR';
        this.clearTimer();
        this.log('error', due, `Fatal worker error: ${msg}`);
      })
      .finally(() => {
        this.inFlightTask = null;
        this.inFlightPromise = null;
        this.persist();
      });
    this.inFlightPromise = p;
    await p;
    return { ran: due };
  }

  private async executeTask(task: WorkerTaskName, now: number): Promise<void> {
    const cfg = this.options.getConfig();
    const sched = this.schedules[task];
    sched.lastRunAt = new Date(now).toISOString().replace(/\.\d{3}Z$/, '+00:00');

    try {
      let summary = '';
      if (task === 'discovery') {
        if (cfg.get('DISCOVERY_PROVIDER', 'csv').toLowerCase() === 'overpass' && cfg.get('OVERPASS_URL')) {
          const found = await discoverOverpass(this.db, cfg, this.options.overpass);
          let added = 0;
          for (const row of found.rows) {
            if (this.db.add(row, false).isNew) added += 1;
          }
          const qualified = qualifyLeads(this.db);
          summary = `discovered=${added} qualified=${qualified} cached=${found.cached ? 'yes' : 'no'}`;
        } else {
          const qualified = qualifyLeads(this.db);
          summary = `overpass skipped; qualified=${qualified}`;
        }
      } else if (task === 'research') {
        qualifyLeads(this.db);
        if (!cfg.yes('AI_RESEARCH') || !cfg.yes('ALLOW_CLOUD_AI')) {
          summary = 'skipped (AI_RESEARCH or ALLOW_CLOUD_AI false)';
        } else {
          const model = new Model(cfg, { db: this.db, transport: this.options.llmTransport });
          if (!model.hasCredentials()) {
            summary = 'paused: missing AI credentials';
            this.log('warn', task, summary);
            sched.failures = 0;
            sched.backoffUntil = null;
            sched.lastResult = summary;
            sched.nextRunAt = now + sched.intervalSeconds * 1000;
            return;
          }
          const pending = this.db.leads.filter(
            (l) => l.stage === 'qualified' && l.demo === 0 && !this.db.insights.has(l.id),
          );
          if (pending.length === 0) {
            summary = 'no qualified leads pending research';
          } else {
            let done = 0;
            for (const lead of pending) {
              if (this.abortDispatch || this.state !== 'RUNNING') break;
              const res = await model.research(lead);
              if (res?.content) {
                this.db.insights.set(lead.id, { notes: res.content.slice(0, 2000), created_at: nowIso() });
                done += 1;
              }
            }
            summary = `researched=${done} calls=${model.researchCalls}/${model.researchLimit} cache_hits=${model.cacheHits}`;
          }
        }
      } else if (task === 'drafting') {
        const candidates = this.db.leads.filter(
          (l) =>
            l.stage === 'qualified' &&
            l.demo === 0 &&
            l.suppression === 0 &&
            !this.db.messages.some((m) => m.lead_id === l.id && m.kind === 'intro' && m.status !== 'cancelled'),
        );
        const aiDraftMode = cfg.yes('ALLOW_CLOUD_AI') && cfg.get('DRAFT_MODE', 'template') === 'ai_review';
        if (aiDraftMode) {
          const model = new Model(cfg, { db: this.db, transport: this.options.llmTransport });
          if (!model.hasCredentials()) {
            summary = 'paused: missing AI credentials';
            this.log('warn', task, summary);
            sched.failures = 0;
            sched.backoffUntil = null;
            sched.lastResult = summary;
            sched.nextRunAt = now + sched.intervalSeconds * 1000;
            return;
          }
          if (candidates.length === 0) {
            const followups = scheduleFollowups(this.db, cfg);
            autoApproveTemplates(this.db, cfg);
            summary = `no new intro candidates; followups=${followups}`;
          } else {
            let drafted = 0;
            for (const lead of candidates) {
              if (this.abortDispatch || this.state !== 'RUNNING') break;
              if (await draftForLead(this.db, cfg, lead, model)) drafted += 1;
            }
            drafted += scheduleFollowups(this.db, cfg);
            autoApproveTemplates(this.db, cfg);
            summary = `drafted=${drafted} calls=${model.draftCalls}/${model.draftLimit} cache_hits=${model.cacheHits}`;
          }
        } else if (candidates.length === 0) {
          const followups = scheduleFollowups(this.db, cfg);
          autoApproveTemplates(this.db, cfg);
          summary = `no new intro candidates; followups=${followups}`;
        } else {
          let drafted = 0;
          for (const lead of candidates) {
            if (this.abortDispatch || this.state !== 'RUNNING') break;
            if (await draftForLead(this.db, cfg, lead)) drafted += 1;
          }
          drafted += scheduleFollowups(this.db, cfg);
          autoApproveTemplates(this.db, cfg);
          summary = `drafted=${drafted}`;
        }
      } else if (task === 'delivery') {
        if (this.abortDispatch || this.state !== 'RUNNING') {
          summary = 'aborted before dispatch';
        } else if (!cfg.yes('LIVE_SEND') || !cfg.yes('AUTO_SEND') || !cfg.yes('CAMPAIGN_APPROVED')) {
          summary = 'safeguard hold (LIVE_SEND/AUTO_SEND/CAMPAIGN_APPROVED not all true)';
        } else {
          const router = new SmtpRouter(cfg);
          const day = new Date(now).toISOString().slice(0, 10);
          const globalUsed = this.db.quotaCounts.global.get(day) ?? 0;
          if (globalUsed >= router.globalDailyCap || this.db.pausedQueues.has('global')) {
            const resetAt = nextUtcMidnightMs(now);
            sched.nextRunAt = resetAt;
            sched.failures = 0;
            sched.backoffUntil = null;
            sched.lastResult = `quota exhausted (${globalUsed}/${router.globalDailyCap}); waiting until UTC reset`;
            this.log('warn', task, sched.lastResult);
            return;
          }
          const sent = await dispatchMessages(this.db, cfg, true, {
            router,
            transport: this.options.smtpTransport,
            stateFile: this.options.stateFile,
            nowMs: now,
            shouldAbort: () => this.abortDispatch || this.state !== 'RUNNING',
          });
          const afterUsed = this.db.quotaCounts.global.get(day) ?? 0;
          if (afterUsed >= router.globalDailyCap) {
            sched.nextRunAt = nextUtcMidnightMs(now);
            sched.failures = 0;
            sched.backoffUntil = null;
            sched.lastResult = `sent=${sent}; global quota reached, waiting until UTC reset`;
            this.log('info', task, sched.lastResult);
            return;
          }
          summary = `sent_accepted=${sent}`;
        }
      }

      sched.failures = 0;
      sched.backoffUntil = null;
      sched.lastResult = summary;
      sched.nextRunAt = now + sched.intervalSeconds * 1000;
      this.log('info', task, summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const safe = sanitizeErrorMessage(msg, this.secrets());
      sched.failures += 1;
      sched.lastResult = `error: ${safe}`;
      if (isTransientError(msg)) {
        const delayMs = computeBackoffMs(sched.failures, this.baseBackoffMs, this.maxBackoffMs);
        sched.backoffUntil = now + delayMs;
        sched.nextRunAt = now + delayMs;
        this.log('warn', task, `Transient error (attempt ${sched.failures}), backoff ${Math.round(delayMs / 1000)}s: ${safe}`);
      } else {
        sched.backoffUntil = null;
        sched.nextRunAt = now + sched.intervalSeconds * 1000;
        this.log('error', task, `Task error (no retry loop): ${safe}`);
      }
    }
  }

  getStatus() {
    const now = this.nowFn();
    const uptimeSeconds = this.startedAt !== null && this.state === 'RUNNING' ? Math.max(0, Math.floor((now - this.startedAt) / 1000)) : 0;

    let nextScheduledAction: { task: WorkerTaskName; at: string; inSeconds: number } | null = null;
    if (this.state === 'RUNNING') {
      const sorted = TASK_ORDER.map((task) => ({
        task,
        atMs: Math.max(this.schedules[task].nextRunAt, this.schedules[task].backoffUntil ?? 0),
      })).sort((a, b) => a.atMs - b.atMs);
      const first = sorted[0];
      if (first) {
        nextScheduledAction = {
          task: first.task,
          at: new Date(first.atMs).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
          inSeconds: Math.max(0, Math.ceil((first.atMs - now) / 1000)),
        };
      }
    }

    return {
      instanceId: this.instanceId,
      state: this.state,
      uptimeSeconds,
      lastActivityAt: this.lastActivityAt,
      stoppedAt: this.stoppedAt,
      lastError: this.lastError,
      inFlightTask: this.inFlightTask,
      nextScheduledAction,
      schedules: Object.fromEntries(
        TASK_ORDER.map((t) => [
          t,
          {
            intervalSeconds: this.schedules[t].intervalSeconds,
            lastRunAt: this.schedules[t].lastRunAt,
            nextRunAt: new Date(this.schedules[t].nextRunAt).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
            backoffUntil: this.schedules[t].backoffUntil
              ? new Date(this.schedules[t].backoffUntil).toISOString().replace(/\.\d{3}Z$/, '+00:00')
              : null,
            failures: this.schedules[t].failures,
            lastResult: this.schedules[t].lastResult,
          },
        ]),
      ),
      pausedQueues: Object.fromEntries(this.db.pausedQueues),
      logs: this.logs.slice(-50),
    };
  }
}
