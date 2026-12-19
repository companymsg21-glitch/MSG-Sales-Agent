/**
 * Phase 06 — Compact, responsive SaaS control dashboard: "MSG Saathi — Sales Intelligence".
 * Pure HTML/CSS/JS (zero frontend build step, zero heavy charting/UI libraries, optimal for 4GB RAM Linux).
 * Clean white / navy / blue design system with tabular numerals, single-elevation hairline borders,
 * zero pill clutter, zero fabricated metrics, 5s visibility-aware polling, and Bearer memory auth.
 */

function escHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderControlDashboardHtml(): string {
  const title = 'MSG Saathi — Sales Intelligence';
  const description =
    'Operational control dashboard for lead discovery, qualification, outreach queue, SMTP quotas, background worker, AI usage, and safeguards.';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<meta name="description" content="${escHtml(description)}">
<meta property="og:title" content="${escHtml(title)}">
<meta property="og:description" content="${escHtml(description)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #f4f7fb;
    --surface: #ffffff;
    --navy: #0f1f38;
    --navy-hover: #172c4d;
    --blue: #1d4ed8;
    --blue-hover: #1e40af;
    --blue-tint: #eff6ff;
    --text: #0f172a;
    --muted: #52627a;
    --border: #dde4ee;
    --border-strong: #c6d1e0;
    --ok: #15803d;
    --warn: #b45309;
    --err: #b91c1c;
    --font-sans: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; }
  .mono, .num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .num { font-family: var(--font-sans); font-variant-numeric: tabular-nums; }

  /* Auth Shell */
  .auth-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--bg); }
  .auth-card { width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 32px; }
  .auth-brand { font-size: 19px; font-weight: 700; color: var(--navy); letter-spacing: -0.02em; margin: 0 0 6px 0; }
  .auth-sub { color: var(--muted); font-size: 13px; margin: 0 0 24px 0; }

  /* App Shell */
  .shell { display: flex; min-height: 100vh; }
  .sidebar { width: 240px; flex-shrink: 0; background: var(--navy); color: #e2e8f0; display: flex; flex-direction: column; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
  .brand { padding: 20px 20px 18px; border-bottom: 1px solid rgba(255,255,255,0.09); }
  .brand-title { font-size: 16px; font-weight: 700; color: #ffffff; letter-spacing: -0.015em; white-space: nowrap; }
  .brand-sub { font-size: 12px; color: #94a3b8; margin-top: 2px; }
  .nav { padding: 12px 10px; display: flex; flex-direction: column; gap: 2px; flex: 1; }
  .nav button { width: 100%; text-align: left; background: transparent; border: none; color: #cbd5e1; font-family: inherit; font-size: 13.5px; font-weight: 500; padding: 9px 12px; border-radius: 6px; cursor: pointer; white-space: nowrap; transition: background 140ms ease, color 140ms ease; }
  .nav button:hover { background: var(--navy-hover); color: #ffffff; }
  .nav button.active { background: var(--blue); color: #ffffff; }
  .nav button:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
  .side-foot { padding: 14px 20px; border-top: 1px solid rgba(255,255,255,0.09); font-size: 12px; color: #94a3b8; }

  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .topbar { height: 58px; background: var(--surface); border-bottom: 1px solid var(--border); padding: 0 24px; display: flex; align-items: center; justify-content: space-between; gap: 16px; position: sticky; top: 0; z-index: 20; }
  .topbar-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .menu-btn { display: none; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 13px; color: var(--text); }
  .page-title { font-size: 16px; font-weight: 600; color: var(--navy); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }

  .seg { display: inline-flex; background: var(--bg); border: 1px solid var(--border); border-radius: 7px; padding: 2px; }
  .seg button { border: none; background: transparent; padding: 5px 11px; font-size: 12.5px; font-weight: 500; color: var(--muted); border-radius: 5px; cursor: pointer; white-space: nowrap; }
  .seg button.active { background: var(--surface); color: var(--navy); font-weight: 600; box-shadow: 0 1px 2px rgba(15,23,42,0.06); }

  .content { padding: 24px; max-width: 1360px; width: 100%; }
  .alert { margin-bottom: 16px; padding: 10px 14px; border: 1px solid var(--border); border-radius: 7px; background: var(--blue-tint); color: var(--navy); font-size: 13px; display: none; }
  .alert.show { display: block; }
  .alert.err { background: #fef2f2; border-color: #fecaca; color: var(--err); }
  .alert.warn { background: #fffbeb; border-color: #fde68a; color: var(--warn); }

  /* Buttons & Inputs */
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 7px 14px; border-radius: 6px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-family: inherit; font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: none; white-space: nowrap; transition: background 140ms ease, border-color 140ms ease; }
  .btn:hover:not(:disabled) { background: var(--bg); border-color: #94a3b8; }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn.primary { background: var(--blue); border-color: var(--blue); color: #ffffff; }
  .btn.primary:hover:not(:disabled) { background: var(--blue-hover); }
  .btn.navy { background: var(--navy); border-color: var(--navy); color: #ffffff; }
  .btn.navy:hover:not(:disabled) { background: var(--navy-hover); }
  .btn.danger { color: var(--err); border-color: #fecaca; }
  .btn.danger:hover:not(:disabled) { background: #fef2f2; }
  .btn.sm { padding: 4px 10px; font-size: 12px; }
  .btn:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }

  input, select, textarea { font-family: inherit; font-size: 13px; color: var(--text); background: var(--surface); border: 1px solid var(--border-strong); border-radius: 6px; padding: 7px 10px; }
  input[type="checkbox"] { width: auto; }
  textarea { width: 100%; min-height: 76px; font-family: var(--font-mono); font-size: 12.5px; }
  label.field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; font-weight: 500; color: var(--muted); }
  label.field input, label.field select { color: var(--text); font-weight: 400; }

  /* Panels & Grids */
  .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 18px 20px; }
  .panel + .panel { margin-top: 16px; }
  .panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
  .panel-title { font-size: 14.5px; font-weight: 600; color: var(--navy); margin: 0; }
  .muted { color: var(--muted); font-size: 12.5px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .between { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }

  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; }
  .kpi-label { font-size: 12px; color: var(--muted); font-weight: 500; }
  .kpi-val { font-size: 24px; font-weight: 700; color: var(--navy); margin-top: 4px; font-variant-numeric: tabular-nums; line-height: 1.2; }
  .kpi-sub { font-size: 11.5px; color: var(--muted); margin-top: 4px; }

  .state-ok { color: var(--ok); font-weight: 600; }
  .state-warn { color: var(--warn); font-weight: 600; }
  .state-err { color: var(--err); font-weight: 600; }
  .state-off { color: var(--muted); font-weight: 600; }

  .split-2 { display: grid; grid-template-columns: 1.2fr 1fr; gap: 16px; }
  .form-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }

  /* Progress Bar */
  .bar { height: 6px; background: #e5ecf5; border-radius: 3px; overflow: hidden; margin-top: 6px; }
  .bar > i { display: block; height: 100%; background: var(--blue); border-radius: 3px; }
  .bar.warn > i { background: var(--warn); }
  .bar.err > i { background: var(--err); }

  /* Table */
  .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; font-size: 13px; }
  th { font-size: 11.5px; font-weight: 600; color: var(--muted); background: #f8fafd; white-space: nowrap; }
  td.num, th.num { text-align: right; }
  tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: #f9fbfe; }
  .subline { font-size: 12px; color: var(--muted); margin-top: 2px; overflow-wrap: anywhere; }
  .empty-state { padding: 32px 20px; text-align: center; color: var(--muted); }
  .empty-state strong { display: block; color: var(--navy); margin-bottom: 6px; font-size: 14px; }

  .feed { list-style: none; margin: 0; padding: 0; }
  .feed li { padding: 8px 0; border-bottom: 1px solid var(--border); display: flex; gap: 12px; align-items: baseline; font-size: 12.5px; }
  .feed li:last-child { border-bottom: none; }
  .feed time { color: var(--muted); font-family: var(--font-mono); font-size: 11.5px; white-space: nowrap; }

  .pagination { display: flex; align-items: center; justify-content: space-between; padding: 12px 0 0; font-size: 12.5px; color: var(--muted); }
  .meta-sep { color: #cbd5e1; margin: 0 5px; }

  .notice { padding: 10px 14px; border: 1px solid var(--border); border-radius: 6px; background: #f8fafd; color: var(--muted); font-size: 12.5px; margin-bottom: 14px; }
  .notice.warn { background: #fffbeb; border-color: #fde68a; color: var(--warn); }

  /* Modal */
  .modal-back { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: none; align-items: center; justify-content: center; padding: 20px; z-index: 60; }
  .modal-back.show { display: flex; }
  .modal { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; max-width: 460px; width: 100%; padding: 24px; }
  .modal h3 { margin: 0 0 8px 0; font-size: 16px; color: var(--navy); }
  .modal p { margin: 0 0 14px 0; font-size: 13px; color: var(--muted); }

  .hidden { display: none !important; }
  .tab-pane { display: none; }
  .tab-pane.active { display: block; }
  .gsi-material-button { display: inline-flex; align-items: center; gap: 10px; background: #ffffff; border: 1px solid #c6d1e0; border-radius: 6px; padding: 7px 14px; font-family: inherit; font-size: 13px; font-weight: 500; color: #0f172a; cursor: pointer; white-space: nowrap; }
  .gsi-material-button:hover:not(:disabled) { background: #f8fafd; border-color: #94a3b8; }
  .gsi-material-button:disabled { opacity: 0.55; cursor: not-allowed; }
  .gsi-material-button-icon { width: 18px; height: 18px; display: inline-flex; }

  @media (max-width: 960px) {
    .sidebar { position: fixed; left: 0; top: 0; z-index: 50; transform: translateX(-100%); transition: transform 180ms ease; }
    .sidebar.open { transform: translateX(0); }
    .menu-btn { display: inline-flex; }
    .split-2 { grid-template-columns: 1fr; }
    .content { padding: 16px; }
    .topbar { padding: 0 14px; }
  }
</style>
</head>
<body>

<div id="auth-view" class="auth-wrap hidden">
  <div class="auth-card">
    <h1 class="auth-brand">MSG Saathi — Sales Intelligence</h1>
    <p id="auth-desc" class="auth-sub">Sign in with your operator password to access the control dashboard.</p>
    <div id="auth-err" class="alert err"></div>
    <form id="auth-form" style="display:flex;flex-direction:column;gap:14px;">
      <label class="field">
        <span id="auth-label">Operator password</span>
        <input id="auth-password" type="password" autocomplete="current-password" minlength="1" required>
      </label>
      <label class="field hidden" id="auth-confirm-wrap">
        <span>Confirm password</span>
        <input id="auth-confirm" type="password" autocomplete="new-password">
      </label>
      <button id="auth-submit" type="submit" class="btn primary" style="height:40px;">Sign in</button>
    </form>
  </div>
</div>

<div id="app-shell" class="shell hidden">
  <aside id="sidebar" class="sidebar" aria-label="Primary navigation">
    <div class="brand">
      <div class="brand-title">MSG Saathi</div>
      <div class="brand-sub">Sales Intelligence</div>
    </div>
    <nav class="nav" id="nav">
      <button type="button" data-tab="overview" class="active">Overview</button>
      <button type="button" data-tab="leads">Leads</button>
      <button type="button" data-tab="queue">Message Queue</button>
      <button type="button" data-tab="conversations">Conversations</button>
      <button type="button" data-tab="senders">Sender Accounts</button>
      <button type="button" data-tab="ai">AI Usage</button>
      <button type="button" data-tab="logs">Activity Logs</button>
      <button type="button" data-tab="settings">Settings</button>
    </nav>
    <div class="side-foot">
      <div>Email-only safeguards active</div>
      <div id="side-mode-text" style="margin-top:4px;">Dry-run mode</div>
    </div>
  </aside>

  <div class="main">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" id="menu-btn" class="menu-btn">Menu</button>
        <div id="page-title" class="page-title">Overview</div>
      </div>
      <div class="topbar-right">
        <div class="seg" role="tablist" aria-label="CRM store">
          <button type="button" id="mode-real" class="active">Real CRM</button>
          <button type="button" id="mode-demo">Demo CRM</button>
        </div>
        <button type="button" id="btn-logout" class="btn sm">Sign out</button>
      </div>
    </header>

    <div class="content">
      <div id="global-alert" class="alert" role="status"></div>

      <!-- OVERVIEW -->
      <section id="tab-overview" class="tab-pane active">
        <div class="panel">
          <div class="between">
            <div>
              <h2 class="panel-title">Background worker</h2>
              <div class="muted" id="worker-meta">Status unavailable</div>
            </div>
            <div class="row">
              <button type="button" class="btn primary" id="wk-start">Start</button>
              <button type="button" class="btn" id="wk-pause">Pause</button>
              <button type="button" class="btn" id="wk-resume">Resume</button>
              <button type="button" class="btn danger" id="wk-stop">Stop</button>
            </div>
          </div>
          <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:24px;font-size:13px;">
            <div><span class="muted">State</span><div id="wk-state" class="state-off" style="margin-top:2px;">STOPPED</div></div>
            <div><span class="muted">Uptime</span><div id="wk-uptime" class="mono" style="margin-top:2px;">0s</div></div>
            <div><span class="muted">Next scheduled action</span><div id="wk-next" class="mono" style="margin-top:2px;">—</div></div>
            <div><span class="muted">Sending mode</span><div id="wk-send-mode" style="margin-top:2px;">Dry-run</div></div>
            <div><span class="muted">Global daily quota</span><div id="wk-quota-label" class="mono" style="margin-top:2px;">0 / 30</div></div>
          </div>
          <div class="bar" id="wk-quota-bar" style="margin-top:10px;"><i style="width:0%"></i></div>
        </div>

        <div id="overview-kpis" class="kpi-grid" style="margin-top:16px;"></div>

        <div class="split-2">
          <div class="panel">
            <div class="panel-head">
              <h3 class="panel-title">Recent worker activity</h3>
              <span class="muted" id="poll-meta">Polling every 5s</span>
            </div>
            <ul id="overview-feed" class="feed">
              <li class="muted">No worker activity recorded yet.</li>
            </ul>
          </div>
          <div class="panel">
            <div class="panel-head">
              <h3 class="panel-title">Integration availability</h3>
            </div>
            <div id="integration-list" style="display:flex;flex-direction:column;gap:10px;font-size:13px;"></div>
            <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border);" class="row">
              <button type="button" class="btn navy" id="btn-run-cycle">Run dry-run cycle</button>
              <button type="button" class="btn" id="btn-load-demo">Seed demo data</button>
              <button type="button" class="btn" id="btn-backup-db">Backup SQLite DB</button>
              <a class="btn" id="btn-export-csv" href="#">Export CSV</a>
            </div>
          </div>
        </div>

        <div class="panel" style="margin-top:16px;">
          <div class="between" style="margin-bottom:10px;">
            <div>
              <h3 class="panel-title">Production readiness</h3>
              <div class="muted" id="readiness-summary">Evaluating integrations…</div>
            </div>
            <button type="button" class="btn sm" id="btn-refresh-readiness">Refresh checks</button>
          </div>
          <div id="readiness-legacy" class="notice warn hidden"></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Integration / safeguard</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody id="readiness-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- LEADS -->
      <section id="tab-leads" class="tab-pane">
        <div class="panel">
          <div class="between" style="margin-bottom:12px;">
            <div class="row" style="flex:1;">
              <input id="lead-q" type="search" placeholder="Search company, city, email, category…" style="min-width:220px;flex:1;max-width:340px;">
              <select id="lead-stage">
                <option value="all">All stages</option>
                <option value="high_priority">High priority (80+)</option>
                <option value="interested">Interested clients</option>
                <option value="qualified">Qualified</option>
                <option value="discovered">Discovered</option>
                <option value="research">Research</option>
                <option value="contacted">Contacted</option>
                <option value="meeting_booked">Meeting booked</option>
                <option value="needs_review">Needs review</option>
                <option value="opted_out">Opted out</option>
              </select>
              <select id="lead-consent">
                <option value="all">All authorization</option>
                <option value="authorized">Authorized</option>
                <option value="contactable_no_consent">Contactable (no consent)</option>
                <option value="no_contact">No contact</option>
                <option value="suppressed">Suppressed</option>
              </select>
              <button type="button" class="btn" id="lead-search-btn">Filter</button>
            </div>
            <div class="row">
              <button type="button" class="btn" id="btn-discover-leads">Discover (Overpass)</button>
              <button type="button" class="btn primary" id="btn-toggle-import">Import CSV</button>
            </div>
          </div>

          <div id="import-box" class="hidden" style="margin-bottom:14px;padding:14px;background:#f8fafd;border:1px solid var(--border);border-radius:6px;">
            <form id="form-import">
              <textarea id="import-csv" placeholder="company,city,category,website,source_url,signal,evidence,email,phone,consent_email_proof"></textarea>
              <div class="between" style="margin-top:8px;">
                <label class="row" style="font-size:12.5px;color:var(--muted);"><input type="checkbox" id="import-consent"> Include verified consent columns</label>
                <div class="row">
                  <button type="button" class="btn sm" id="btn-cancel-import">Cancel</button>
                  <button type="submit" class="btn primary sm">Import to Real CRM</button>
                </div>
              </div>
            </form>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Verified contact</th>
                  <th class="num">Score</th>
                  <th>Authorization</th>
                  <th>Service &amp; channel</th>
                  <th>History</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="leads-tbody"></tbody>
            </table>
          </div>
          <div class="pagination">
            <span id="leads-page-info">Page 1 / 1</span>
            <div class="row">
              <button type="button" class="btn sm" id="leads-prev">Previous</button>
              <button type="button" class="btn sm" id="leads-next">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- MESSAGE QUEUE -->
      <section id="tab-queue" class="tab-pane">
        <div class="panel">
          <div class="between" style="margin-bottom:12px;">
            <div class="row">
              <select id="msg-status">
                <option value="all">All statuses</option>
                <option value="draft">Draft</option>
                <option value="approved">Approved</option>
                <option value="sending">Sending</option>
                <option value="sent">Accepted (sent)</option>
                <option value="failed">Failed</option>
                <option value="bounced">Bounced</option>
                <option value="uncertain">Uncertain</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <select id="msg-channel">
                <option value="all">All channels</option>
                <option value="email">Email</option>
                <option value="manual">Manual</option>
                <option value="whatsapp">WhatsApp</option>
              </select>
              <button type="button" class="btn" id="msg-filter-btn">Filter</button>
            </div>
            <button type="button" class="btn danger" id="btn-live-send-trigger">Send approved (confirmed)</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Lead &amp; channel</th>
                  <th>Status</th>
                  <th>Message preview</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="queue-tbody"></tbody>
            </table>
          </div>
          <div class="pagination">
            <span id="queue-page-info">Page 1 / 1</span>
            <div class="row">
              <button type="button" class="btn sm" id="queue-prev">Previous</button>
              <button type="button" class="btn sm" id="queue-next">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- CONVERSATIONS -->
      <section id="tab-conversations" class="tab-pane">
        <div id="gmail-notice" class="notice warn">Email reply automation is unavailable until a supported inbox integration is configured — authorize the centralized Gmail Reply-To inbox below (read-only over HTTPS; IMAP raw TCP is blocked in this runtime). Manual reply recording remains available.</div>
        <div class="panel">
          <div class="between">
            <div>
              <h3 class="panel-title">Centralized Gmail Reply-To inbox</h3>
              <div class="muted" id="gmail-status-text">Not authorized · Connect with Google to read replies</div>
            </div>
            <div class="row">
              <button type="button" id="btn-gmail-signin" class="gsi-material-button">
                <span class="gsi-material-button-icon">
                  <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                  </svg>
                </span>
                <span>Sign in with Google</span>
              </button>
              <button type="button" id="btn-gmail-sync" class="btn primary" disabled>Sync Gmail replies</button>
              <button type="button" id="btn-gmail-signout" class="btn sm hidden">Disconnect</button>
            </div>
          </div>
        </div>
        <div class="panel">
          <h3 class="panel-title" style="margin-bottom:10px;">Record inbound reply / consent / outcome</h3>
          <form id="form-record" class="row">
            <select id="rec-kind">
              <option value="reply">Inbound reply</option>
              <option value="consent">Email opt-in proof</option>
              <option value="status">Verified stage</option>
              <option value="bant">BANT evidence</option>
            </select>
            <input id="rec-lead" type="number" min="1" placeholder="Lead ID" required style="width:92px;">
            <select id="rec-sub">
              <option value="email">email</option>
              <option value="manual">manual</option>
            </select>
            <input id="rec-text" type="text" placeholder="Message body or evidence proof (min 12 chars)" required style="flex:1;min-width:220px;">
            <button type="submit" class="btn primary">Record</button>
          </form>
        </div>
        <div class="panel">
          <div class="panel-head"><h3 class="panel-title">Recorded replies &amp; operator actions</h3></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Lead</th>
                  <th>Channel</th>
                  <th>Intent &amp; status</th>
                  <th>Message &amp; operator action</th>
                </tr>
              </thead>
              <tbody id="conv-tbody"></tbody>
            </table>
          </div>
          <div class="pagination">
            <span id="conv-page-info">Page 1 / 1</span>
            <div class="row">
              <button type="button" class="btn sm" id="conv-prev">Previous</button>
              <button type="button" class="btn sm" id="conv-next">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- SENDER ACCOUNTS -->
      <section id="tab-senders" class="tab-pane">
        <div class="panel">
          <div class="between" style="margin-bottom:12px;">
            <div>
              <h3 class="panel-title">Configured SMTP profiles (max 7)</h3>
              <div class="muted" id="smtp-summary">Loading sender configuration…</div>
            </div>
            <div class="muted">Global Reply-To: <span id="smtp-reply-to" class="mono">—</span></div>
          </div>
          <div id="paused-queues-box" class="notice warn hidden"></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Sender</th>
                  <th>Provider &amp; purpose</th>
                  <th>Configuration</th>
                  <th>Daily quota</th>
                  <th>Provider quota</th>
                  <th>Verification</th>
                </tr>
              </thead>
              <tbody id="senders-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="between" style="margin-bottom:12px;">
            <div>
              <h3 class="panel-title">WhatsApp Business accounts (max 7)</h3>
              <div class="muted" id="wa-summary">Loading WhatsApp profiles…</div>
            </div>
            <div class="muted" id="wa-webhook-status">Webhook: —</div>
          </div>
          <div id="wa-metrics" class="row" style="margin-bottom:12px;gap:18px;font-size:12.5px;"></div>
          <div id="wa-paused-queues-box" class="notice warn hidden"></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Purpose &amp; template</th>
                  <th>Status</th>
                  <th>Limit &amp; quality</th>
                  <th>Number quota</th>
                  <th>WABA quota</th>
                  <th>Verification</th>
                </tr>
              </thead>
              <tbody id="wa-senders-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- AI USAGE -->
      <section id="tab-ai" class="tab-pane">
        <div id="ai-cred-notice" class="notice warn hidden"></div>
        <div id="ai-kpis" class="kpi-grid"></div>
        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title">Task usage breakdown</h3>
            <span class="muted" id="ai-meta"></span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Task</th>
                  <th class="num">API calls</th>
                  <th class="num">Budget limit</th>
                  <th class="num">Max output tokens</th>
                  <th class="num">Failures</th>
                  <th class="num">Cache hits</th>
                  <th class="num">Tokens (in / out)</th>
                  <th class="num">Estimated cost</th>
                </tr>
              </thead>
              <tbody id="ai-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- ACTIVITY LOGS -->
      <section id="tab-logs" class="tab-pane">
        <div class="panel">
          <div class="between" style="margin-bottom:12px;">
            <div class="row">
              <select id="logs-kind">
                <option value="all">All events</option>
                <option value="worker">Worker lifecycle</option>
                <option value="llm_error">AI errors</option>
                <option value="discovered">Discovered</option>
                <option value="qualified">Qualified</option>
                <option value="send_">Delivery outcomes</option>
                <option value="queue_">Queue pauses</option>
              </select>
              <button type="button" class="btn" id="logs-filter-btn">Filter</button>
            </div>
            <span class="muted">Sanitized server logs — secrets are redacted</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Source</th>
                  <th>Type</th>
                  <th class="num">Lead</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody id="logs-tbody"></tbody>
            </table>
          </div>
          <div class="pagination">
            <span id="logs-page-info">Page 1 / 1</span>
            <div class="row">
              <button type="button" class="btn sm" id="logs-prev">Previous</button>
              <button type="button" class="btn sm" id="logs-next">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- SETTINGS -->
      <section id="tab-settings" class="tab-pane">
        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title">Operational settings</h3>
            <span class="muted">Validated server-side · Secrets never exposed</span>
          </div>
          <form id="form-settings">
            <div class="form-grid">
              <label class="field">Discovery interval (seconds)
                <input name="discoveryIntervalSeconds" id="set-discovery" type="number" min="60" max="86400" required>
              </label>
              <label class="field">Sending interval (seconds)
                <input name="sendIntervalSeconds" id="set-interval" type="number" min="1" max="86400" required>
              </label>
              <label class="field">Global daily cap
                <input name="globalDailyCap" id="set-global-cap" type="number" min="1" max="500" required>
              </label>
              <label class="field">Brevo provider daily cap
                <input name="brevoDailyCap" id="set-brevo-cap" type="number" min="1" max="500" required>
              </label>
              <label class="field">Standard SMTP daily cap
                <input name="smtpDailyCap" id="set-smtp-cap" type="number" min="1" max="500" required>
              </label>
              <label class="field">Default sender daily cap
                <input name="senderDailyCap" id="set-sender-cap" type="number" min="1" max="500" required>
              </label>
              <label class="field">Business category (OSM)
                <input name="osmCategory" id="set-category" type="text" required>
              </label>
              <label class="field">Target city
                <input name="targetCity" id="set-city" type="text" placeholder="e.g. Patna">
              </label>
              <label class="field">Overpass bounding box (s,w,n,e)
                <input name="overpassBbox" id="set-bbox" type="text" placeholder="25.55,85.05,25.68,85.25">
              </label>
              <label class="field">AI research budget
                <input name="llmResearchLimit" id="set-res-limit" type="number" min="0" max="1000" required>
              </label>
              <label class="field">AI drafting budget
                <input name="llmDraftLimit" id="set-draft-limit" type="number" min="0" max="1000" required>
              </label>
            </div>
            <div style="margin-top:16px;" class="row">
              <button type="submit" class="btn primary">Save settings</button>
              <span class="muted" id="set-saved-msg"></span>
            </div>
          </form>
        </div>

        <div class="panel">
          <h3 class="panel-title" style="margin-bottom:10px;">Read-only safety gates (server environment)</h3>
          <div id="safeguards-grid" class="kpi-grid" style="margin-bottom:0;"></div>
          <p class="muted" style="margin:12px 0 0 0;">Live sending, WhatsApp, and cloud AI flags are controlled exclusively by server environment variables so the dashboard cannot bypass opt-in or approval safeguards.</p>
        </div>
      </section>
    </div>
  </div>
</div>

<!-- Confirmation Modal for Live Send -->
<div id="confirm-modal" class="modal-back" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
  <div class="modal">
    <h3 id="confirm-title">Confirm live sending</h3>
    <p id="confirm-desc">Type <strong>ENABLE LIVE SEND</strong> to dispatch approved, consented email drafts. Server-side environment flags (LIVE_SEND, AUTO_SEND, CAMPAIGN_APPROVED) are still enforced.</p>
    <input id="confirm-input" type="text" placeholder="ENABLE LIVE SEND" style="width:100%;margin-bottom:14px;">
    <div class="row" style="justify-content:flex-end;">
      <button type="button" class="btn" id="confirm-cancel">Cancel</button>
      <button type="button" class="btn danger" id="confirm-ok">Proceed</button>
    </div>
  </div>
</div>

<script>
(function () {
  var authToken = '';
  var gmailAccessToken = '';
  var authNeedsSetup = false;
  var currentTab = 'overview';
  var currentMode = 'real';
  var leadPage = 1, queuePage = 1, convPage = 1, logsPage = 1;
  var pollTimer = null;
  var countdownTimer = null;
  var nextActionSec = null;
  var nextActionTask = '';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }
  function safeUrl(u) {
    var s = String(u || '').trim();
    if (/^(https?:\\/\\/|mailto:)/i.test(s)) return s;
    return '';
  }
  function showAlert(msg, kind) {
    var el = document.getElementById('global-alert');
    if (!msg) { el.className = 'alert'; el.textContent = ''; return; }
    el.textContent = msg;
    el.className = 'alert show' + (kind === 'err' ? ' err' : kind === 'warn' ? ' warn' : '');
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(Number(sec || 0)));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h > 0) return h + 'h ' + m + 'm ' + s + 's';
    if (m > 0) return m + 'm ' + s + 's';
    return s + 's';
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').replace('+00:00', 'Z').slice(0, 19);
  }

  async function api(url, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    if (authToken) headers['Authorization'] = 'Bearer ' + authToken;
    var res = await fetch(url, Object.assign({}, opts, { headers: headers }));
    var data = {};
    try { data = await res.json(); } catch (_) {}
    if (res.status === 401 && url.indexOf('/api/auth/') !== 0) {
      authToken = '';
      stopPolling();
      showAuth(Boolean(data.needsSetup));
      throw new Error(data.error || 'Authentication required');
    }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function showAuth(needsSetup) {
    authNeedsSetup = needsSetup;
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-view').classList.remove('hidden');
    document.getElementById('auth-err').className = 'alert err';
    document.getElementById('auth-password').value = '';
    document.getElementById('auth-confirm').value = '';
    if (needsSetup) {
      document.getElementById('auth-desc').textContent = 'First-run setup: create an operator password (minimum 8 characters) to protect administrative APIs.';
      document.getElementById('auth-label').textContent = 'New operator password';
      document.getElementById('auth-confirm-wrap').classList.remove('hidden');
      document.getElementById('auth-submit').textContent = 'Create password & enter';
      document.getElementById('auth-password').minLength = 8;
    } else {
      document.getElementById('auth-desc').textContent = 'Sign in with your operator password to access MSG Saathi — Sales Intelligence.';
      document.getElementById('auth-label').textContent = 'Operator password';
      document.getElementById('auth-confirm-wrap').classList.add('hidden');
      document.getElementById('auth-submit').textContent = 'Sign in';
      document.getElementById('auth-password').minLength = 1;
    }
  }

  function showApp() {
    document.getElementById('auth-view').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    refreshCurrent(true);
    startPolling();
  }

  document.getElementById('auth-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var pw = document.getElementById('auth-password').value;
    var errEl = document.getElementById('auth-err');
    errEl.className = 'alert err';
    try {
      if (authNeedsSetup) {
        var cf = document.getElementById('auth-confirm').value;
        if (pw !== cf) throw new Error('Passwords do not match');
        var res = await fetch('/api/auth/setup', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pw }),
        });
        var d = await res.json();
        if (!res.ok) throw new Error(d.error || 'Setup failed');
        authToken = d.token;
      } else {
        var res2 = await fetch('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pw }),
        });
        var d2 = await res2.json();
        if (!res2.ok) throw new Error(d2.error || 'Invalid password');
        authToken = d2.token;
      }
      showApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.className = 'alert err show';
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async function () {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    authToken = '';
    stopPolling();
    showAuth(false);
  });

  // Tab navigation
  var TITLES = {
    overview: 'Overview', leads: 'Leads', queue: 'Message Queue',
    conversations: 'Conversations', senders: 'Sender Accounts',
    ai: 'AI Usage', logs: 'Activity Logs', settings: 'Settings',
  };
  function switchTab(tab) {
    currentTab = tab;
    document.getElementById('page-title').textContent = TITLES[tab] || 'Overview';
    var buttons = document.querySelectorAll('#nav button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle('active', buttons[i].dataset.tab === tab);
    }
    var panes = document.querySelectorAll('.tab-pane');
    for (var j = 0; j < panes.length; j++) {
      panes[j].classList.toggle('active', panes[j].id === 'tab-' + tab);
    }
    document.getElementById('sidebar').classList.remove('open');
    showAlert('');
    refreshCurrent(false);
  }
  document.getElementById('nav').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-tab]');
    if (btn) switchTab(btn.dataset.tab);
  });
  document.getElementById('menu-btn').addEventListener('click', function () {
    document.getElementById('sidebar').classList.toggle('open');
  });

  // Mode toggle
  function setMode(m) {
    currentMode = m;
    leadPage = 1; queuePage = 1; convPage = 1;
    document.getElementById('mode-real').classList.toggle('active', m === 'real');
    document.getElementById('mode-demo').classList.toggle('active', m === 'demo');
    refreshCurrent(false);
  }
  document.getElementById('mode-real').addEventListener('click', function () { setMode('real'); });
  document.getElementById('mode-demo').addEventListener('click', function () { setMode('demo'); });

  function stateCls(st) {
    if (st === 'RUNNING') return 'state-ok';
    if (st === 'PAUSED') return 'state-warn';
    if (st === 'ERROR') return 'state-err';
    return 'state-off';
  }

  async function loadOverview() {
    var o = await api('/api/overview');
    var w = o.worker, c = o.counts, q = o.quota, ig = o.integrations;
    var wkEl = document.getElementById('wk-state');
    wkEl.textContent = w.state + (w.inFlightTask ? ' (' + w.inFlightTask + ')' : '');
    wkEl.className = stateCls(w.state);
    document.getElementById('wk-uptime').textContent = fmtDur(w.uptimeSeconds);
    document.getElementById('worker-meta').textContent =
      'Instance ' + w.instanceId + ' · Last activity: ' + (w.lastActivityAt ? fmtTime(w.lastActivityAt) : 'none');

    if (w.nextScheduledAction) {
      nextActionTask = w.nextScheduledAction.task;
      nextActionSec = w.nextScheduledAction.inSeconds;
      document.getElementById('wk-next').textContent = nextActionTask + ' in ' + fmtDur(nextActionSec);
    } else {
      nextActionTask = ''; nextActionSec = null;
      document.getElementById('wk-next').textContent = 'Idle';
    }

    var modeLabel = ig.dryRunMode ? 'Dry-run (safe)' : 'Live sending active';
    document.getElementById('wk-send-mode').textContent = modeLabel;
    document.getElementById('wk-send-mode').className = ig.dryRunMode ? 'state-ok' : 'state-warn';
    document.getElementById('side-mode-text').textContent = modeLabel;

    document.getElementById('wk-quota-label').textContent = q.globalUsed + ' / ' + q.globalDailyCap + ' (' + q.utilizationPct + '%)';
    var qbar = document.getElementById('wk-quota-bar');
    qbar.className = 'bar' + (q.utilizationPct >= 100 ? ' err' : q.utilizationPct >= 80 ? ' warn' : '');
    qbar.firstElementChild.style.width = q.utilizationPct + '%';

    var cm = o.conversionMetrics || { contacted: 0, replied: 0, interested: 0, meetingBooked: 0, closedWon: 0, replyRatePct: 0, conversionRatePct: 0 };
    var cards = [
      ['Discovered leads', c.discoveredLeads, 'Real CRM only'],
      ['Qualified leads', c.qualifiedLeads, 'Deterministic rules'],
      ['High-priority leads', c.highQualityLeads, 'Score 80+'],
      ['Authorized contacts', c.authorizedContacts, 'Opt-in evidence recorded'],
      ['Emails accepted (SMTP)', c.emailsAccepted, 'Provider accepted'],
      ['WhatsApp messages', ig.whatsappEnabled ? c.whatsappMessages : 'Disabled', ig.whatsappEnabled ? 'Enabled' : 'Integration off'],
      ['Replies received', c.repliesReceived, cm.replyRatePct + '% reply rate (' + cm.replied + '/' + cm.contacted + ')'],
      ['Interested / won', cm.interested + ' / ' + cm.closedWon, cm.conversionRatePct + '% conv. (' + cm.meetingBooked + ' booked)'],
      ['Pending operator actions', c.pendingOperatorActions || 0, 'Escalations & reply drafts'],
      ['Failed / bounced', c.failedSends + ' / ' + c.bouncedSends, c.uncertainSends + ' uncertain'],
      ['Pending drafts', c.pendingDrafts, 'Awaiting review/send'],
    ];
    document.getElementById('overview-kpis').innerHTML = cards.map(function (x) {
      return '<div class="kpi"><div class="kpi-label">' + esc(x[0]) + '</div><div class="kpi-val">' + esc(x[1]) + '</div><div class="kpi-sub">' + esc(x[2]) + '</div></div>';
    }).join('');

    var feed = document.getElementById('overview-feed');
    if (!w.recentLogs || !w.recentLogs.length) {
      feed.innerHTML = '<li class="muted">No worker activity recorded yet. Start the worker to begin scheduled checks.</li>';
    } else {
      feed.innerHTML = w.recentLogs.slice().reverse().map(function (l) {
        return '<li><time>' + esc(fmtTime(l.ts).slice(11)) + '</time><span><strong>' + esc(l.task) + '</strong> · ' + esc(l.message) + '</span></li>';
      }).join('');
    }

    var ints = [
      ['WhatsApp channel', ig.whatsappEnabled ? 'Enabled' : 'Disabled (email-only)', ig.whatsappEnabled ? 'state-warn' : 'state-off'],
      ['IMAP reply polling', ig.imapAvailable ? 'Available' : 'Unavailable (raw TCP blocked)', 'state-off'],
      ['AI provider (' + ig.aiModel + ')', ig.aiCredentialsConfigured ? 'Configured' : 'Unavailable (key missing)', ig.aiCredentialsConfigured ? 'state-ok' : 'state-warn'],
      ['Groq fallback', ig.groqFallbackEnabled ? 'Enabled' : 'Disabled by default', 'state-off'],
      ['Campaign sending', ig.dryRunMode ? 'Dry-run (live flags off)' : 'Live send enabled', ig.dryRunMode ? 'state-ok' : 'state-warn'],
    ];
    document.getElementById('integration-list').innerHTML = ints.map(function (x) {
      return '<div class="between"><span class="muted">' + esc(x[0]) + '</span><span class="' + x[2] + '">' + esc(x[1]) + '</span></div>';
    }).join('');
    await loadReadiness();
  }

  async function loadReadiness() {
    var r = await api('/api/readiness');
    var sum = document.getElementById('readiness-summary');
    sum.textContent = r.overallReady ? 'Overall: READY (all checks verified)' : 'Overall: NOT READY (one or more integrations unconfigured, untested, or failed)';
    sum.className = r.overallReady ? 'state-ok' : 'state-warn';
    var leg = document.getElementById('readiness-legacy');
    if (r.legacyPythonSqlite && !r.legacyPythonSqlite.found) {
      leg.textContent = 'Legacy Python SQLite database not present in this environment; no recovery was fabricated.';
      leg.classList.remove('hidden');
    } else {
      leg.classList.add('hidden');
    }
    document.getElementById('readiness-tbody').innerHTML = (r.checks || []).map(function (ch) {
      var cls = ch.status === 'READY' ? 'state-ok' : ch.status === 'FAILED' ? 'state-err' : ch.status === 'NOT_TESTED' ? 'state-warn' : 'state-off';
      return '<tr><td><strong>' + esc(ch.label) + '</strong></td><td class="mono ' + cls + '">' + esc(ch.status) + '</td><td class="muted">' + esc(ch.detail) + '</td></tr>';
    }).join('');
  }

  async function loadLeads() {
    var q = document.getElementById('lead-q').value;
    var st = document.getElementById('lead-stage').value;
    var co = document.getElementById('lead-consent').value;
    var url = '/api/leads?mode=' + encodeURIComponent(currentMode) + '&q=' + encodeURIComponent(q) + '&stage=' + encodeURIComponent(st) + '&consent=' + encodeURIComponent(co) + '&page=' + leadPage + '&pageSize=20';
    var data = await api(url);
    leadPage = data.page;
    document.getElementById('leads-page-info').textContent = 'Page ' + data.page + ' / ' + data.totalPages + ' · ' + data.total + ' total';
    document.getElementById('leads-prev').disabled = data.page <= 1;
    document.getElementById('leads-next').disabled = data.page >= data.totalPages;
    var tb = document.getElementById('leads-tbody');
    if (!data.items.length) {
      tb.innerHTML = '<tr><td colspan="7"><div class="empty-state"><strong>No matching leads</strong>Import authorized CSV records or run Overpass discovery.</div></td></tr>';
      return;
    }
    tb.innerHTML = data.items.map(function (l) {
      var web = safeUrl(l.website);
      var src = safeUrl(l.email_source_url || l.source_url);
      var authText = l.consentStatus === 'authorized' ? '<span class="state-ok">Authorized</span>'
        : l.consentStatus === 'suppressed' ? '<span class="state-err">Suppressed</span>'
        : l.consentStatus === 'contactable_no_consent' ? '<span class="state-warn">No consent</span>'
        : '<span class="state-off">No contact</span>';
      var flags = (l.demo ? ' · SIMULATED' : '') + (l.duplicateFlag ? ' · Duplicate skipped' : '');
      var act = l.suppression ? '<span class="muted">Opted out</span>' : '<button type="button" class="btn danger sm" data-stop="' + esc(l.id) + '">Stop</button>';
      var bd = l.scoreBreakdown ? 'S' + l.scoreBreakdown.serviceMatch + ' · N' + l.scoreBreakdown.businessNeed + ' · I' + l.scoreBreakdown.purchaseIntent + ' · R' + l.scoreBreakdown.businessRelevance + ' · C' + l.scoreBreakdown.contactQuality : '';
      var chNote = l.assignedChannel + (l.channelLocked ? ' (locked)' : '') + ' · ' + l.assignedSender;
      var evNote = l.evidence ? '<div class="subline" title="' + esc(l.evidence) + '">Evidence: ' + esc(String(l.evidence).slice(0, 80)) + (String(l.evidence).length > 80 ? '…' : '') + '</div>' : '';
      var chHist = (l.contactHistory.channels && l.contactHistory.channels.length) ? ' (' + l.contactHistory.channels.join(', ') + ')' : '';
      return '<tr>' +
        '<td><strong>' + esc(l.company) + '</strong><div class="subline">' + esc(l.category || '—') + ' · ' + esc(l.city || '—') + flags + '</div>' + evNote +
        (web ? '<div class="subline"><a href="' + esc(web) + '" target="_blank" rel="noopener noreferrer">' + esc(l.website) + '</a></div>' : '') + '</td>' +
        '<td><div>' + esc(l.email || '—') + '</div><div class="subline">' + esc(l.phone || '—') + (src ? ' · <a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer">Source</a>' : '') + '</div></td>' +
        '<td class="num"><strong>' + esc(l.score) + '</strong><div class="subline">' + esc(l.stage) + '</div>' + (bd ? '<div class="subline mono" style="font-size:10.5px;">' + esc(bd) + '</div>' : '') + '</td>' +
        '<td>' + authText + '</td>' +
        '<td><div>' + esc(l.recommendedService) + '</div><div class="subline">' + esc(chNote) + '</div></td>' +
        '<td class="num">' + esc(l.contactHistory.messages) + ' msg · ' + esc(l.contactHistory.replies) + ' rep<div class="subline">' + esc(l.contactHistory.lastStatus + chHist) + '</div></td>' +
        '<td>' + act + '</td>' +
        '</tr>';
    }).join('');
  }

  async function loadQueue() {
    var st = document.getElementById('msg-status').value;
    var ch = document.getElementById('msg-channel').value;
    var data = await api('/api/messages?mode=' + encodeURIComponent(currentMode) + '&status=' + encodeURIComponent(st) + '&channel=' + encodeURIComponent(ch) + '&page=' + queuePage + '&pageSize=20');
    queuePage = data.page;
    document.getElementById('queue-page-info').textContent = 'Page ' + data.page + ' / ' + data.totalPages + ' · ' + data.total + ' total';
    document.getElementById('queue-prev').disabled = data.page <= 1;
    document.getElementById('queue-next').disabled = data.page >= data.totalPages;
    var tb = document.getElementById('queue-tbody');
    if (!data.items.length) {
      tb.innerHTML = '<tr><td colspan="5"><div class="empty-state"><strong>No messages in queue</strong>Run a dry-run cycle to draft outreach messages.</div></td></tr>';
      return;
    }
    tb.innerHTML = data.items.map(function (m) {
      var stCls = m.status === 'sent' ? 'state-ok' : (m.status === 'failed' || m.status === 'bounced' ? 'state-err' : (m.status === 'uncertain' ? 'state-warn' : 'state-off'));
      var btns = '';
      if (!m.demo && (m.status === 'draft' || m.status === 'approved') && m.channel !== 'manual') {
        btns += '<button type="button" class="btn sm" data-approve="' + esc(m.id) + '">Approve</button> ';
        if (m.status === 'draft' && m.approved === 0 && m.mode === 'template') {
          btns += '<button type="button" class="btn sm" data-regen="' + esc(m.id) + '">Regenerate</button> ';
        }
        btns += '<button type="button" class="btn sm" data-compose="' + esc(m.id) + '">Compose</button>';
      }
      var preview = String(m.body || '').slice(0, 150) + (String(m.body || '').length > 150 ? '…' : '');
      return '<tr>' +
        '<td class="mono">#' + esc(m.id) + '</td>' +
        '<td><strong>' + esc(m.company || 'Lead #' + m.lead_id) + '</strong><div class="subline">' + esc(m.channel) + ' · ' + esc(m.sender_profile) + ' · rev ' + esc(m.revision || 1) + (m.source_provider ? ' · ' + esc(m.source_provider) : '') + '</div></td>' +
        '<td><span class="' + stCls + '">' + esc(m.status) + '</span>' + (m.wa_delivery_status ? '<div class="subline">Meta: ' + esc(m.wa_delivery_status) + '</div>' : '') + (m.error ? '<div class="subline">' + esc(m.error) + '</div>' : '') + '</td>' +
        '<td><div><strong>' + esc(m.subject) + '</strong></div><div class="subline">' + esc(preview) + '</div><div id="compose-' + esc(m.id) + '"></div></td>' +
        '<td style="white-space:nowrap;">' + btns + '</td>' +
        '</tr>';
    }).join('');
  }

  async function loadConversations() {
    var data = await api('/api/conversations?mode=' + encodeURIComponent(currentMode) + '&page=' + convPage + '&pageSize=20');
    convPage = data.page;
    document.getElementById('conv-page-info').textContent = 'Page ' + data.page + ' / ' + data.totalPages + ' · ' + data.total + ' total';
    document.getElementById('conv-prev').disabled = data.page <= 1;
    document.getElementById('conv-next').disabled = data.page >= data.totalPages;
    var tb = document.getElementById('conv-tbody');
    if (!data.items.length) {
      tb.innerHTML = '<tr><td colspan="5"><div class="empty-state"><strong>No replies recorded</strong>Record inbound prospect replies manually above.</div></td></tr>';
      return;
    }
    tb.innerHTML = data.items.map(function (r) {
      var stCls = r.status === 'escalated' ? 'state-warn' : r.status === 'suppressed' ? 'state-err' : r.status === 'draft_pending' ? 'state-ok' : 'muted';
      var actionNote = '';
      if (r.escalation_reason) actionNote += '<div class="subline state-warn">Action: ' + esc(r.escalation_reason) + '</div>';
      if (r.pending_draft_id) actionNote += '<div class="subline">Draft #' + esc(r.pending_draft_id) + ' awaiting operator approval in Message Queue</div>';
      return '<tr><td class="mono" style="white-space:nowrap;">' + esc(fmtTime(r.created_at)) + '</td>' +
        '<td><strong>' + esc(r.company || 'Lead #' + r.lead_id) + '</strong><div class="subline">' + esc(r.city) + ' · ' + esc(r.stage) + '</div></td>' +
        '<td>' + esc(r.channel) + '</td>' +
        '<td><div>' + esc(r.intent) + '</div><div class="subline ' + stCls + '">' + esc(r.status || 'reviewed') + '</div></td>' +
        '<td><div>' + esc(r.body) + '</div>' + actionNote + '</td></tr>';
    }).join('');
    await loadGmailStatus();
  }

  async function loadGmailStatus() {
    var st = await api('/api/gmail/status');
    var el = document.getElementById('gmail-status-text');
    var notice = document.getElementById('gmail-notice');
    if (st.authorized && st.authorizedEmail) {
      el.textContent = 'Authorized: ' + st.authorizedEmail + (st.lastSyncAt ? ' · Last sync: ' + fmtTime(st.lastSyncAt) : '');
      el.className = 'state-ok';
      notice.textContent = 'Centralized Gmail Reply-To inbox is connected (read-only over HTTPS). Click Sync Gmail replies to ingest new replies.';
      notice.className = 'notice';
    } else if (st.lastError) {
      el.textContent = 'Not authorized · ' + st.lastError;
      el.className = 'state-warn';
    } else {
      el.textContent = st.configured ? 'Not authorized · Sign in with Google to read replies' : 'Gmail OAuth config not present';
      el.className = 'muted';
    }
    document.getElementById('btn-gmail-sync').disabled = !gmailAccessToken;
    document.getElementById('btn-gmail-signout').classList.toggle('hidden', !gmailAccessToken);
  }

  async function loadSenders() {
    var data = await api('/api/smtp/status');
    document.getElementById('smtp-summary').textContent = 'Global daily cap: ' + data.globalUsed + ' / ' + data.globalDailyCap + ' · Interval: ' + data.sendIntervalSeconds + 's';
    document.getElementById('smtp-reply-to').textContent = data.globalReplyTo;
    var pausedKeys = Object.keys(data.pausedQueues || {});
    var pb = document.getElementById('paused-queues-box');
    if (pausedKeys.length) {
      pb.classList.remove('hidden');
      pb.innerHTML = 'Paused queues: ' + pausedKeys.map(function (k) {
        return '<strong>' + esc(k) + '</strong> (' + esc(data.pausedQueues[k].reason) + ') <button type="button" class="btn sm" data-resume-scope="' + esc(k) + '">Resume</button>';
      }).join(' · ');
    } else {
      pb.classList.add('hidden');
    }
    var tb = document.getElementById('senders-tbody');
    tb.innerHTML = data.profiles.map(function (p) {
      var pct = p.dailyCap > 0 ? Math.min(100, Math.round((p.usedToday / p.dailyCap) * 100)) : 0;
      return '<tr>' +
        '<td><strong>' + esc(p.id) + '</strong><div class="subline">' + esc(p.verifiedDomain || 'Domain unset') + '</div></td>' +
        '<td>' + esc(p.provider.toUpperCase()) + '<div class="subline">' + esc(p.purpose) + '</div></td>' +
        '<td><span class="' + (p.configured ? 'state-ok' : 'state-warn') + '">' + (p.configured ? 'Configured' : 'Incomplete') + '</span></td>' +
        '<td class="mono">' + p.usedToday + ' / ' + p.dailyCap + '<div class="bar"><i style="width:' + pct + '%"></i></div></td>' +
        '<td class="mono">' + p.providerUsedToday + ' used today</td>' +
        '<td><button type="button" class="btn sm" data-verify-smtp="' + esc(p.id) + '" ' + (p.configured ? '' : 'disabled') + '>Verify SMTP</button><div id="smtp-res-' + esc(p.id) + '" class="subline"></div></td>' +
        '</tr>';
    }).join('');
    await loadWhatsAppSenders();
  }

  async function loadWhatsAppSenders() {
    var wa = await api('/api/whatsapp/status');
    var modeTxt = wa.enabled ? 'Enabled' : 'Disabled (WHATSAPP_ENABLED=false)';
    document.getElementById('wa-summary').textContent =
      modeTxt + ' · Global cap: ' + wa.globalUsed + ' / ' + wa.globalDailyCap + ' · Min lead score: ' + wa.minLeadScore + '+ (opted-in only)';
    var whEl = document.getElementById('wa-webhook-status');
    whEl.textContent = 'Webhook: ' + (wa.webhookConfigured ? 'Configured' : 'Unconfigured');
    whEl.className = wa.webhookConfigured ? 'state-ok' : 'muted';

    var dm = wa.deliveryMetrics || { sent: 0, delivered: 0, read: 0, failed: 0, uncertain: 0 };
    document.getElementById('wa-metrics').innerHTML = [
      ['Sent', dm.sent, ''],
      ['Delivered', dm.delivered, 'state-ok'],
      ['Read', dm.read, 'state-ok'],
      ['Failed', dm.failed, dm.failed > 0 ? 'state-err' : ''],
      ['Uncertain', dm.uncertain, dm.uncertain > 0 ? 'state-warn' : ''],
    ].map(function (x) {
      return '<span><span class="muted">' + esc(x[0]) + ':</span> <strong class="mono ' + x[2] + '">' + esc(x[1]) + '</strong></span>';
    }).join('');

    var waPausedKeys = Object.keys(wa.pausedQueues || {});
    var wpb = document.getElementById('wa-paused-queues-box');
    if (waPausedKeys.length) {
      wpb.classList.remove('hidden');
      wpb.innerHTML = 'Paused WhatsApp queues: ' + waPausedKeys.map(function (k) {
        return '<strong>' + esc(k) + '</strong> (' + esc(wa.pausedQueues[k].reason) + ') <button type="button" class="btn sm" data-resume-wa="' + esc(k) + '">Resume</button>';
      }).join(' · ');
    } else {
      wpb.classList.add('hidden');
    }

    var wtb = document.getElementById('wa-senders-tbody');
    if (!wa.profiles || !wa.profiles.length) {
      wtb.innerHTML = '<tr><td colspan="7"><div class="empty-state"><strong>No WhatsApp profiles configured</strong>Configure server-side Meta Cloud API environment variables to add authorized business numbers.</div></td></tr>';
      return;
    }
    wtb.innerHTML = wa.profiles.map(function (p) {
      var pct = p.dailyCap > 0 ? Math.min(100, Math.round((p.usedToday / p.dailyCap) * 100)) : 0;
      var ver = p.verification || null;
      var qStatus = 'Unverified';
      var qCls = 'muted';
      if (ver) {
        if (ver.ok) {
          qStatus = (ver.verifiedName || ver.displayPhoneNumber || 'Verified');
          qCls = 'state-ok';
        } else {
          qStatus = 'Failed: ' + (ver.error || 'Error');
          qCls = 'state-err';
        }
      }
      var limitHtml = ver && (ver.messagingLimitTier || ver.qualityRating)
        ? '<div>' + esc(ver.messagingLimitTier || 'Tier unavailable') + '</div><div class="subline">Quality: ' + esc(ver.qualityRating || '—') + '</div>'
        : '<span class="muted">—</span>';
      var pausedNote = (wa.pausedQueues && (wa.pausedQueues['wa:number:' + p.id] || wa.pausedQueues['wa:waba:' + p.wabaId] || wa.pausedQueues['global'] || wa.pausedQueues['wa:global']))
        ? '<div class="subline state-warn">Queue paused</div>' : '';
      return '<tr>' +
        '<td><strong>' + esc(p.id) + '</strong><div class="subline mono">' + esc(p.apiVersion) + '</div></td>' +
        '<td><div>' + esc(p.purpose) + '</div><div class="subline">Template: ' + esc(p.approvedTemplate || 'none set') + '</div></td>' +
        '<td><span class="' + (p.configured ? 'state-ok' : 'state-off') + '">' + (p.configured ? 'Configured' : 'Unconfigured') + '</span>' + pausedNote + '</td>' +
        '<td>' + limitHtml + '</td>' +
        '<td class="mono">' + esc(p.usedToday) + ' / ' + esc(p.dailyCap) + '<div class="bar"><i style="width:' + pct + '%"></i></div></td>' +
        '<td class="mono">' + esc(p.wabaUsedToday) + ' used<div class="subline">' + esc(p.wabaId || 'WABA unset') + '</div></td>' +
        '<td><button type="button" class="btn sm" data-verify-wa="' + esc(p.id) + '" ' + (p.configured ? '' : 'disabled') + '>Verify</button>' +
        '<div id="wa-res-' + esc(p.id) + '" class="subline ' + qCls + '">' + esc(qStatus) + '</div></td>' +
        '</tr>';
    }).join('');
  }

  async function loadAi() {
    var d = await api('/api/llm/status');
    var notice = document.getElementById('ai-cred-notice');
    if (!d.credentialsConfigured) {
      notice.textContent = 'AI credentials are not configured in the server environment (GEMINI_API_KEY missing). AI-dependent worker tasks pause safely without crashing.';
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
    }
    document.getElementById('ai-meta').textContent = 'Primary: ' + d.provider + ' · ' + d.model + ' · Cache entries: ' + d.cacheEntries;
    document.getElementById('ai-kpis').innerHTML = [
      ['Credentials', d.credentialsConfigured ? 'Configured' : 'Missing', d.provider + ' / ' + d.model],
      ['Groq fallback', d.groqFallbackEnabled ? 'Enabled' : 'Disabled', d.groqCircuitOpen ? 'Circuit open' : 'Circuit closed'],
      ['Gemini circuit', d.geminiCircuitOpen ? 'Open' : 'Closed', 'Bounded retries'],
      ['Total cached items', d.cacheEntries, 'Public facts only'],
    ].map(function (x) {
      return '<div class="kpi"><div class="kpi-label">' + esc(x[0]) + '</div><div class="kpi-val" style="font-size:20px;">' + esc(x[1]) + '</div><div class="kpi-sub">' + esc(x[2]) + '</div></div>';
    }).join('');
    var rows = [
      ['Research', d.tasks.research, d.researchLimit, d.researchMaxTokens],
      ['Drafting', d.tasks.draft, d.draftLimit, d.draftMaxTokens],
    ];
    document.getElementById('ai-tbody').innerHTML = rows.map(function (r) {
      var m = r[1];
      return '<tr><td><strong>' + r[0] + '</strong></td>' +
        '<td class="num">' + m.calls + '</td>' +
        '<td class="num">' + r[2] + '</td>' +
        '<td class="num">' + r[3] + '</td>' +
        '<td class="num">' + m.failures + '</td>' +
        '<td class="num">' + m.cacheHits + '</td>' +
        '<td class="num">' + m.inputTokens + ' / ' + m.outputTokens + '</td>' +
        '<td class="num mono">$' + Number(m.estimatedCostUsd || 0).toFixed(6) + '</td></tr>';
    }).join('');
  }

  async function loadLogs() {
    var k = document.getElementById('logs-kind').value;
    var data = await api('/api/logs?kind=' + encodeURIComponent(k) + '&page=' + logsPage + '&pageSize=40');
    logsPage = data.page;
    document.getElementById('logs-page-info').textContent = 'Page ' + data.page + ' / ' + data.totalPages + ' · ' + data.total + ' total';
    document.getElementById('logs-prev').disabled = data.page <= 1;
    document.getElementById('logs-next').disabled = data.page >= data.totalPages;
    var tb = document.getElementById('logs-tbody');
    if (!data.items.length) {
      tb.innerHTML = '<tr><td colspan="5"><div class="empty-state"><strong>No activity logs</strong>Worker and audit events will appear here.</div></td></tr>';
      return;
    }
    tb.innerHTML = data.items.map(function (e) {
      return '<tr><td class="mono" style="white-space:nowrap;">' + esc(fmtTime(e.ts)) + '</td>' +
        '<td>' + esc(e.source) + '</td><td class="mono">' + esc(e.kind) + '</td>' +
        '<td class="num">' + (e.lead_id ? '#' + esc(e.lead_id) : '—') + '</td>' +
        '<td>' + esc(e.detail) + '</td></tr>';
    }).join('');
  }

  async function loadSettings() {
    var s = await api('/api/settings');
    document.getElementById('set-discovery').value = s.discoveryIntervalSeconds;
    document.getElementById('set-interval').value = s.sendIntervalSeconds;
    document.getElementById('set-global-cap').value = s.globalDailyCap;
    document.getElementById('set-brevo-cap').value = s.brevoDailyCap;
    document.getElementById('set-smtp-cap').value = s.smtpDailyCap;
    document.getElementById('set-sender-cap').value = s.senderDailyCap;
    document.getElementById('set-category').value = s.osmCategory;
    document.getElementById('set-city').value = s.targetCity;
    document.getElementById('set-bbox').value = s.overpassBbox;
    document.getElementById('set-res-limit').value = s.llmResearchLimit;
    document.getElementById('set-draft-limit').value = s.llmDraftLimit;
    var sg = s.safeguards;
    document.getElementById('safeguards-grid').innerHTML = [
      ['WhatsApp enabled', sg.whatsappEnabled ? 'Yes' : 'Disabled'],
      ['Sending mode', sg.dryRunMode ? 'Dry-run (safe)' : 'Live enabled'],
      ['LIVE_SEND env', sg.liveSend ? 'true' : 'false'],
      ['AUTO_SEND env', sg.autoSend ? 'true' : 'false'],
      ['CAMPAIGN_APPROVED', sg.campaignApproved ? 'true' : 'false'],
      ['Draft mode', sg.draftMode],
    ].map(function (x) {
      return '<div class="kpi"><div class="kpi-label">' + esc(x[0]) + '</div><div class="kpi-val" style="font-size:18px;">' + esc(x[1]) + '</div></div>';
    }).join('');
  }

  async function refreshCurrent(forceOverview) {
    if (!authToken || document.hidden) return;
    try {
      if (forceOverview || currentTab === 'overview') await loadOverview();
      if (currentTab === 'leads') await loadLeads();
      else if (currentTab === 'queue') await loadQueue();
      else if (currentTab === 'conversations') await loadConversations();
      else if (currentTab === 'senders') await loadSenders();
      else if (currentTab === 'ai') await loadAi();
      else if (currentTab === 'logs') await loadLogs();
      else if (currentTab === 'settings') await loadSettings();
    } catch (err) {
      showAlert(err.message, 'err');
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(function () {
      if (document.hidden || !authToken) return;
      if (currentTab === 'overview') loadOverview().catch(function () {});
      else if (currentTab === 'logs') loadLogs().catch(function () {});
    }, 5000);
    countdownTimer = setInterval(function () {
      if (nextActionSec !== null && nextActionSec > 0 && !document.hidden) {
        nextActionSec -= 1;
        var el = document.getElementById('wk-next');
        if (el && nextActionTask) el.textContent = nextActionTask + ' in ' + fmtDur(nextActionSec);
      }
    }, 1000);
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }
  document.addEventListener('visibilitychange', function () {
    var meta = document.getElementById('poll-meta');
    if (document.hidden) {
      if (meta) meta.textContent = 'Polling paused (tab hidden)';
    } else if (authToken) {
      if (meta) meta.textContent = 'Polling every 5s';
      refreshCurrent(true);
    }
  });

  // Worker controls
  ['start', 'pause', 'resume', 'stop'].forEach(function (act) {
    document.getElementById('wk-' + act).addEventListener('click', async function () {
      try {
        await api('/api/worker/' + act, { method: 'POST' });
        showAlert('Worker ' + act + ' completed.', 'ok');
        await loadOverview();
      } catch (err) { showAlert(err.message, 'err'); }
    });
  });

  document.getElementById('btn-run-cycle').addEventListener('click', async function () {
    try {
      var res = await api('/api/cycle', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: currentMode, live: false }),
      });
      showAlert('Dry-run cycle complete · qualified=' + res.qualified_new_real + ' · drafted=' + res.drafted + ' · sent=' + res.sent_accepted, 'ok');
      refreshCurrent(true);
    } catch (err) { showAlert(err.message, 'err'); }
  });
  document.getElementById('btn-load-demo').addEventListener('click', async function () {
    try {
      await api('/api/demo', { method: 'POST' });
      showAlert('Isolated demo CRM seeded (SIMULATED data only).', 'ok');
      setMode('demo');
    } catch (err) { showAlert(err.message, 'err'); }
  });
  document.getElementById('btn-refresh-readiness').addEventListener('click', function () {
    loadReadiness().catch(function (err) { showAlert(err.message, 'err'); });
  });
  document.getElementById('btn-backup-db').addEventListener('click', async function () {
    try {
      var res = await api('/api/db/backup', { method: 'POST' });
      showAlert('SQLite backup created: ' + res.file + ' (' + res.bytes + ' bytes)', 'ok');
    } catch (err) { showAlert(err.message, 'err'); }
  });
  document.getElementById('btn-gmail-signin').addEventListener('click', async function () {
    try {
      var cfgRes = await api('/api/gmail/config');
      if (!cfgRes.configured || !cfgRes.firebaseConfig) {
        throw new Error('Gmail OAuth client configuration is missing');
      }
      var appMod = await import('https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js');
      var authMod = await import('https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js');
      var fbApp = appMod.getApps().length ? appMod.getApps()[0] : appMod.initializeApp(cfgRes.firebaseConfig);
      var fbAuth = authMod.getAuth(fbApp);
      var provider = new authMod.GoogleAuthProvider();
      (cfgRes.scopes || ['https://www.googleapis.com/auth/gmail.readonly']).forEach(function (sc) {
        provider.addScope(sc);
      });
      var result = await authMod.signInWithPopup(fbAuth, provider);
      var cred = authMod.GoogleAuthProvider.credentialFromResult(result);
      if (!cred || !cred.accessToken) throw new Error('No Google access token returned');
      gmailAccessToken = cred.accessToken;
      authMod.onAuthStateChanged(fbAuth, function (u) {
        if (!u) { gmailAccessToken = ''; }
      });
      showAlert('Google account authorized in memory. Click Sync Gmail replies to verify inbox access.', 'ok');
      await loadGmailStatus();
    } catch (err) {
      showAlert('Gmail sign-in failed: ' + err.message, 'err');
    }
  });
  document.getElementById('btn-gmail-sync').addEventListener('click', async function () {
    if (!gmailAccessToken) {
      showAlert('Sign in with Google first to authorize Gmail read-only access.', 'warn');
      return;
    }
    try {
      var res = await api('/api/gmail/sync', {
        method: 'POST',
        headers: { 'X-Gmail-Access-Token': gmailAccessToken },
      });
      showAlert('Gmail sync complete · matched=' + res.lastMatched + ' · duplicates=' + res.lastDuplicates + ' · unmatched=' + res.lastUnmatched, 'ok');
      await loadConversations();
    } catch (err) {
      showAlert(err.message, 'err');
      await loadGmailStatus();
    }
  });
  document.getElementById('btn-gmail-signout').addEventListener('click', function () {
    gmailAccessToken = '';
    showAlert('Disconnected Gmail session from browser memory.', 'ok');
    loadGmailStatus();
  });

  document.getElementById('btn-export-csv').addEventListener('click', async function (e) {
    e.preventDefault();
    try {
      var res = await fetch('/api/export', { headers: { Authorization: 'Bearer ' + authToken } });
      if (!res.ok) throw new Error('Export failed');
      var blob = await res.blob();
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'export.csv';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    } catch (err) { showAlert(err.message, 'err'); }
  });

  // Filters & pagination
  document.getElementById('lead-search-btn').addEventListener('click', function () { leadPage = 1; loadLeads(); });
  document.getElementById('leads-prev').addEventListener('click', function () { if (leadPage > 1) { leadPage--; loadLeads(); } });
  document.getElementById('leads-next').addEventListener('click', function () { leadPage++; loadLeads(); });
  document.getElementById('msg-filter-btn').addEventListener('click', function () { queuePage = 1; loadQueue(); });
  document.getElementById('queue-prev').addEventListener('click', function () { if (queuePage > 1) { queuePage--; loadQueue(); } });
  document.getElementById('queue-next').addEventListener('click', function () { queuePage++; loadQueue(); });
  document.getElementById('conv-prev').addEventListener('click', function () { if (convPage > 1) { convPage--; loadConversations(); } });
  document.getElementById('conv-next').addEventListener('click', function () { convPage++; loadConversations(); });
  document.getElementById('logs-filter-btn').addEventListener('click', function () { logsPage = 1; loadLogs(); });
  document.getElementById('logs-prev').addEventListener('click', function () { if (logsPage > 1) { logsPage--; loadLogs(); } });
  document.getElementById('logs-next').addEventListener('click', function () { logsPage++; loadLogs(); });

  // Import & discovery
  document.getElementById('btn-toggle-import').addEventListener('click', function () {
    document.getElementById('import-box').classList.toggle('hidden');
  });
  document.getElementById('btn-cancel-import').addEventListener('click', function () {
    document.getElementById('import-box').classList.add('hidden');
  });
  document.getElementById('form-import').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      var res = await api('/api/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: document.getElementById('import-csv').value, withConsent: document.getElementById('import-consent').checked }),
      });
      showAlert('Imported ' + res.imported + ' lead(s); ' + res.consented + ' consent record(s).', 'ok');
      document.getElementById('import-box').classList.add('hidden');
      setMode('real');
    } catch (err) { showAlert(err.message, 'err'); }
  });
  document.getElementById('btn-discover-leads').addEventListener('click', async function () {
    try {
      var res = await api('/api/discover', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      showAlert('Discovery complete · new=' + res.discovered + ' · duplicates=' + res.duplicates + ' · qualified=' + res.qualified + ' · cached=' + res.cached, 'ok');
      loadLeads();
    } catch (err) { showAlert(err.message, 'err'); }
  });

  // Record reply / consent / status / BANT
  document.getElementById('rec-kind').addEventListener('change', function () {
    var k = this.value;
    var opts = {
      reply: ['email', 'manual'],
      consent: ['email'],
      status: ['meeting_booked', 'closed_won', 'closed_lost', 'later', 'needs_review'],
      bant: ['budget', 'authority', 'need', 'timeline'],
    }[k];
    document.getElementById('rec-sub').innerHTML = opts.map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('');
  });
  document.getElementById('form-record').addEventListener('submit', async function (e) {
    e.preventDefault();
    var kind = document.getElementById('rec-kind').value;
    var id = Number(document.getElementById('rec-lead').value);
    var sub = document.getElementById('rec-sub').value;
    var text = document.getElementById('rec-text').value;
    try {
      if (kind === 'reply') await api('/api/leads/' + id + '/reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: sub, body: text, mode: currentMode }) });
      else if (kind === 'consent') await api('/api/leads/' + id + '/consent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: sub, proof: text, mode: currentMode }) });
      else if (kind === 'status') await api('/api/leads/' + id + '/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: sub, proof: text, mode: currentMode }) });
      else await api('/api/leads/' + id + '/bant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dimension: sub, proof: text, mode: currentMode }) });
      showAlert('Recorded successfully.', 'ok');
      document.getElementById('rec-text').value = '';
      loadConversations();
    } catch (err) { showAlert(err.message, 'err'); }
  });

  // Settings submit
  document.getElementById('form-settings').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      var payload = {
        discoveryIntervalSeconds: Number(document.getElementById('set-discovery').value),
        sendIntervalSeconds: Number(document.getElementById('set-interval').value),
        globalDailyCap: Number(document.getElementById('set-global-cap').value),
        brevoDailyCap: Number(document.getElementById('set-brevo-cap').value),
        smtpDailyCap: Number(document.getElementById('set-smtp-cap').value),
        senderDailyCap: Number(document.getElementById('set-sender-cap').value),
        osmCategory: document.getElementById('set-category').value.trim(),
        targetCity: document.getElementById('set-city').value.trim(),
        overpassBbox: document.getElementById('set-bbox').value.trim(),
        llmResearchLimit: Number(document.getElementById('set-res-limit').value),
        llmDraftLimit: Number(document.getElementById('set-draft-limit').value),
      };
      await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      document.getElementById('set-saved-msg').textContent = 'Saved and validated.';
      showAlert('Operational settings saved.', 'ok');
    } catch (err) {
      document.getElementById('set-saved-msg').textContent = '';
      showAlert(err.message, 'err');
    }
  });

  // Live send confirmation modal
  document.getElementById('btn-live-send-trigger').addEventListener('click', function () {
    document.getElementById('confirm-input').value = '';
    document.getElementById('confirm-modal').classList.add('show');
  });
  document.getElementById('confirm-cancel').addEventListener('click', function () {
    document.getElementById('confirm-modal').classList.remove('show');
  });
  document.getElementById('confirm-ok').addEventListener('click', async function () {
    if (document.getElementById('confirm-input').value.trim() !== 'ENABLE LIVE SEND') {
      showAlert('Confirmation phrase did not match. Live send cancelled.', 'warn');
      return;
    }
    document.getElementById('confirm-modal').classList.remove('show');
    try {
      var res = await api('/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ live: true, confirmed: true }) });
      showAlert('Dispatch completed · accepted=' + res.sent_accepted, 'ok');
      loadQueue();
    } catch (err) { showAlert(err.message, 'err'); }
  });

  // Delegated row actions
  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (!(t instanceof HTMLElement)) return;
    try {
      if (t.dataset.stop) {
        await api('/api/leads/' + t.dataset.stop + '/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: currentMode }) });
        showAlert('Suppressed lead #' + t.dataset.stop, 'ok');
        loadLeads();
      } else if (t.dataset.approve) {
        await api('/api/messages/' + t.dataset.approve + '/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: currentMode }) });
        showAlert('Approved draft #' + t.dataset.approve + ' (not sent)', 'ok');
        loadQueue();
      } else if (t.dataset.regen) {
        await api('/api/messages/' + t.dataset.regen + '/regenerate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: currentMode }) });
        showAlert('Regenerated draft #' + t.dataset.regen, 'ok');
        loadQueue();
      } else if (t.dataset.compose) {
        var c = await api('/api/messages/' + t.dataset.compose + '/compose?mode=' + encodeURIComponent(currentMode));
        var box = document.getElementById('compose-' + t.dataset.compose);
        var u = safeUrl(c.url);
        if (box && u) box.innerHTML = '<div style="margin-top:6px;"><a class="btn sm" href="' + esc(u) + '">Open ' + esc(c.channel) + ' draft</a></div>';
      } else if (t.dataset.verifySmtp) {
        var id = t.dataset.verifySmtp;
        var outEl = document.getElementById('smtp-res-' + id);
        if (outEl) outEl.textContent = 'Testing connection…';
        try {
          var v = await api('/api/smtp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: id }) });
          if (outEl) { outEl.textContent = v.ok ? 'Connection & auth OK' : ('Failed: ' + (v.error || v.code)); outEl.className = 'subline ' + (v.ok ? 'state-ok' : 'state-err'); }
        } catch (verr) {
          if (outEl) { outEl.textContent = 'Error: ' + verr.message; outEl.className = 'subline state-err'; }
        }
      } else if (t.dataset.resumeScope) {
        await api('/api/smtp/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: t.dataset.resumeScope }) });
        showAlert('Resumed queue ' + t.dataset.resumeScope, 'ok');
        loadSenders();
      } else if (t.dataset.verifyWa) {
        var wid = t.dataset.verifyWa;
        var wOutEl = document.getElementById('wa-res-' + wid);
        if (wOutEl) { wOutEl.textContent = 'Checking Meta Graph API…'; wOutEl.className = 'subline muted'; }
        try {
          var wv = await api('/api/whatsapp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: wid }) });
          if (wOutEl) {
            wOutEl.textContent = wv.ok ? ('Verified: ' + (wv.verifiedName || wv.displayPhoneNumber || 'OK')) : ('Failed: ' + (wv.error || wv.code));
            wOutEl.className = 'subline ' + (wv.ok ? 'state-ok' : 'state-err');
          }
          loadWhatsAppSenders();
        } catch (werr) {
          if (wOutEl) { wOutEl.textContent = 'Error: ' + werr.message; wOutEl.className = 'subline state-err'; }
        }
      } else if (t.dataset.resumeWa) {
        await api('/api/whatsapp/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: t.dataset.resumeWa }) });
        showAlert('Resumed WhatsApp queue ' + t.dataset.resumeWa, 'ok');
        loadWhatsAppSenders();
      }
    } catch (err) { showAlert(err.message, 'err'); }
  });

  // Boot: check auth status
  fetch('/api/auth/status').then(function (r) { return r.json(); }).then(function (st) {
    showAuth(Boolean(st.needsSetup));
  }).catch(function () { showAuth(false); });
})();
</script>
</body>
</html>`;
}
