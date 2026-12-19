/** Metrics, CSV export, and HTML dashboard ported from saathi/report.py (exact visual design preserved). */

import type { Config } from './config.js';
import { renderControlDashboardHtml } from './dashboard.js';
import { type DB, nowIso } from './db.js';

export function esc(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function excelSafe(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@]/.test(s.trimStart()) ? `'${s}` : s;
}

function csvCell(value: unknown): string {
  const s = excelSafe(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export interface Metrics {
  candidates_added_last_hour: number;
  candidate_hourly_goal: number;
  qualified_last_hour: number;
  qualified_hourly_goal: number;
  discovered_leads: number;
  qualified_leads: number;
  contactable_leads: number;
  authorized_leads: number;
  real_prospects: number;
  qualified_pipeline: number;
  interested: number;
  meetings_booked: number;
  closed_paid: number;
  opted_out: number;
  sent_accepted: number;
  failed_sends: number;
  bounced_sends: number;
  pending_drafts: number;
  uncertain_sends: number;
  demo_records: number;
}

export function computeMetrics(db: DB, c: Config): Metrics {
  const cutoffMs = Date.now() - 3600 * 1000;
  const realLeadIds = new Set(db.leads.filter((l) => l.demo === 0).map((l) => l.id));

  const qualifiedIds = new Set<number>();
  const discoveredIds = new Set<number>();
  for (const e of db.events) {
    if (e.lead_id === null || !realLeadIds.has(e.lead_id)) continue;
    if (Date.parse(e.ts) < cutoffMs) continue;
    if (e.kind === 'qualified') qualifiedIds.add(e.lead_id);
    if (e.kind === 'discovered') discoveredIds.add(e.lead_id);
  }

  const realLeads = db.leads.filter((l) => l.demo === 0);
  const qualifiedCount = realLeads.filter((l) => l.stage === 'qualified').length;
  const contactableCount = realLeads.filter((l) => l.suppression === 0 && Boolean(l.email)).length;
  const authorizedCount = realLeads.filter(
    (l) => l.suppression === 0 && Boolean(l.email) && Boolean(l.consent_email) && !db.suppression.has(l.email),
  ).length;
  return {
    candidates_added_last_hour: discoveredIds.size,
    candidate_hourly_goal: c.num('TARGET_CANDIDATES_PER_HOUR', 1000, 1, 1000),
    qualified_last_hour: qualifiedIds.size,
    qualified_hourly_goal: c.num('TARGET_QUALIFIED_PER_HOUR', 10, 1, 1000),
    discovered_leads: realLeads.length,
    qualified_leads: qualifiedCount,
    contactable_leads: contactableCount,
    authorized_leads: authorizedCount,
    real_prospects: realLeads.length,
    qualified_pipeline: qualifiedCount,
    interested: realLeads.filter((l) => l.stage === 'interested').length,
    meetings_booked: realLeads.filter((l) => l.stage === 'meeting_booked').length,
    closed_paid: realLeads.filter((l) => l.stage === 'closed_won').length,
    opted_out: realLeads.filter((l) => l.suppression === 1).length,
    sent_accepted: db.messages.filter((m) => m.status === 'sent' && realLeadIds.has(m.lead_id)).length,
    failed_sends: db.messages.filter((m) => m.status === 'failed' && realLeadIds.has(m.lead_id)).length,
    bounced_sends: db.messages.filter((m) => m.status === 'bounced' && realLeadIds.has(m.lead_id)).length,
    pending_drafts: db.messages.filter(
      (m) => (m.status === 'draft' || m.status === 'approved') && realLeadIds.has(m.lead_id),
    ).length,
    uncertain_sends: db.messages.filter((m) => m.status === 'uncertain').length,
    demo_records: db.leads.filter((l) => l.demo === 1).length,
  };
}

export function exportCsv(db: DB): string {
  const keys = [
    'id',
    'company',
    'category',
    'city',
    'website',
    'source_url',
    'signal',
    'evidence',
    'score',
    'stage',
    'reason',
  ] as const;
  const rows = db.leads
    .filter((l) => l.demo === 0)
    .sort((a, b) => b.score - a.score || a.id - b.id);
  const lines = [
    keys.join(','),
    ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function renderDashboardHtml(): string {
  return renderControlDashboardHtml();
}

export function renderLegacyDashboardHtml(): string {
  const title = 'MSG Saathi Sales Agent';
  const description =
    'Local-first, bounded AI SDR and CRM dashboard for prospecting, scoring, outreach drafting, reply classification, and funnel tracking.';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<style>
  body { font: 15px system-ui, -apple-system, sans-serif; background: #f4f6f9; color: #182638; margin: 0; }
  main { max-width: 1250px; margin: auto; padding: 28px; }
  header { padding: 24px 0; border-bottom: 1px solid #ccd5df; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px; align-items: flex-end; }
  h1 { font-size: 32px; margin: 0; }
  h2 { margin-top: 32px; margin-bottom: 12px; }
  small { color: #526476; display: block; margin-top: 6px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button, a.btn, select, input, textarea { font: inherit; font-size: 14px; }
  button, a.btn { background: #ffffff; color: #174e6a; border: 1px solid #ccd5df; padding: 7px 12px; border-radius: 8px; cursor: pointer; text-decoration: none; display: inline-block; }
  button:hover, a.btn:hover { background: #e8eef5; }
  button.primary { background: #174e6a; color: #ffffff; border-color: #174e6a; }
  button.primary:hover { background: #123e54; }
  button.danger { color: #8c2626; border-color: #e0b8b8; }
  button.danger:hover { background: #f9ecec; }
  .status-bar { margin-top: 16px; padding: 12px 16px; border-radius: 8px; background: #e8eef5; color: #182638; border: 1px solid #ccd5df; display: none; }
  .status-bar.error { background: #f9ecec; color: #7a1c1c; border-color: #e0b8b8; }
  .status-bar.show { display: block; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 24px; }
  .metric, article, .panel { background: white; border: 1px solid #d8e0e8; padding: 18px; border-radius: 12px; }
  .metric b { display: block; font-size: 29px; color: #174e6a; }
  .metric span { color: #526476; }
  table { width: 100%; border-collapse: collapse; background: white; }
  th, td { padding: 12px; text-align: left; border-bottom: 1px solid #e2e7ee; vertical-align: top; overflow-wrap: anywhere; }
  th { color: #36526c; background: #e8eef5; }
  .scroll { overflow-x: auto; border: 1px solid #d8e0e8; border-radius: 12px; background: white; }
  article { margin-bottom: 8px; }
  article p { white-space: pre-wrap; overflow-wrap: anywhere; margin: 10px 0 0 0; }
  .article-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: center; }
  .panels { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-top: 24px; }
  .panel h3 { margin: 0 0 10px 0; font-size: 16px; color: #36526c; }
  .form-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; align-items: center; }
  input, select, textarea { border: 1px solid #ccd5df; border-radius: 6px; padding: 6px 8px; background: #fff; color: #182638; }
  textarea { width: 100%; box-sizing: border-box; min-height: 76px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .muted { color: #526476; font-size: 13px; }
  .compose-box { margin-top: 10px; padding: 10px; background: #f4f6f9; border: 1px solid #d8e0e8; border-radius: 8px; }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>MSG Saathi · Sales Agent</h1>
      <small id="snapshot-meta">Local CRM snapshot · Real leads and simulated records are separated. Sent means provider accepted, not delivered or paid.</small>
    </div>
    <div class="toolbar">
      <button id="btn-mode-real" type="button">Real CRM</button>
      <button id="btn-mode-demo" type="button" class="primary">Demo CRM</button>
      <button id="btn-run-cycle" type="button">Run Cycle</button>
      <button id="btn-load-demo" type="button">Load Demo Data</button>
      <button id="btn-doctor" type="button">Doctor</button>
      <a class="btn" href="/api/export" download="export.csv">Export CSV</a>
    </div>
  </header>

  <div id="status-bar" class="status-bar" role="status"></div>

  <div id="metrics-grid" class="grid"></div>

  <h2>Lead pipeline</h2>
  <div class="scroll">
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Business</th>
          <th>Category</th>
          <th>City</th>
          <th>Score</th>
          <th>Stage</th>
          <th>Reason</th>
          <th>Evidence source</th>
          <th>AI research suggestion</th>
          <th>Site observation</th>
          <th>Data</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody id="leads-body"></tbody>
    </table>
  </div>

  <div class="panels">
    <section class="panel">
      <h3>Import authorized CSV leads</h3>
      <form id="form-import">
        <textarea id="import-csv" placeholder="company,city,category,website,source_url,signal,evidence,email,phone,consent_email_proof,consent_wa_proof"></textarea>
        <div class="form-row" style="margin-top:8px;">
          <label><input type="checkbox" id="import-with-consent"> Include verified consent columns (--with-consent)</label>
          <button type="submit" class="primary">Import CSV</button>
        </div>
        <span class="muted">Imported records go to the Real CRM. Demo data is always isolated.</span>
      </form>
    </section>

    <section class="panel">
      <h3>Record inbound reply / consent / outcome</h3>
      <form id="form-action">
        <div class="form-row">
          <select id="action-kind">
            <option value="reply">Record reply</option>
            <option value="consent">Record consent</option>
            <option value="status">Record verified status</option>
            <option value="bant">Record BANT evidence</option>
          </select>
          <input id="action-lead-id" type="number" min="1" placeholder="Lead ID" required style="width:90px;">
          <select id="action-sub">
            <option value="email">email</option>
            <option value="whatsapp">whatsapp</option>
            <option value="manual">manual</option>
          </select>
        </div>
        <div class="form-row">
          <input id="action-text" type="text" placeholder="Reply body or evidence proof (min 12 chars for consent/status/BANT)" required style="flex:1; min-width:220px;">
          <button type="submit" class="primary">Submit</button>
        </div>
      </form>
    </section>
  </div>

  <div id="doctor-panel" class="panel" style="margin-top:16px; display:none;">
    <h3>Doctor configuration check</h3>
    <pre id="doctor-output" style="margin:0; font-size:13px; overflow-x:auto;"></pre>
  </div>

  <h2>Outreach queue</h2>
  <div id="queue-list"></div>
</main>

<script>
(function () {
  var currentMode = 'demo';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showStatus(msg, isError) {
    var el = document.getElementById('status-bar');
    el.textContent = msg;
    el.className = 'status-bar show' + (isError ? ' error' : '');
  }

  async function api(url, opts) {
    var res = await fetch(url, opts);
    var data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function setMode(mode) {
    currentMode = mode;
    document.getElementById('btn-mode-real').className = mode === 'real' ? 'primary' : '';
    document.getElementById('btn-mode-demo').className = mode === 'demo' ? 'primary' : '';
    refresh();
  }

  async function refresh() {
    try {
      var data = await api('/api/state?mode=' + encodeURIComponent(currentMode));
      document.getElementById('snapshot-meta').textContent =
        'Local CRM snapshot (' + (currentMode === 'demo' ? 'DEMO' : 'REAL') + ') · ' +
        data.timestamp + ' UTC · Real leads and simulated records are separated. Sent means provider accepted, not delivered or paid.';

      var grid = document.getElementById('metrics-grid');
      var entries = Object.entries(data.metrics);
      grid.innerHTML = entries.map(function (kv) {
        var label = kv[0].replace(/_/g, ' ').replace(/\\b\\w/g, function (c) { return c.toUpperCase(); });
        return '<div class="metric"><b>' + esc(kv[1]) + '</b><span>' + esc(label) + '</span></div>';
      }).join('');

      var tbody = document.getElementById('leads-body');
      if (!data.leads.length) {
        tbody.innerHTML = '<tr><td colspan="12" class="muted">No leads in this CRM store yet.</td></tr>';
      } else {
        tbody.innerHTML = data.leads.map(function (l) {
          var actions = l.suppression
            ? '<span class="muted">Opted out</span>'
            : '<button type="button" class="danger" data-stop="' + esc(l.id) + '">Stop</button>';
          return '<tr>' +
            '<td>' + esc(l.id) + '</td>' +
            '<td>' + esc(l.company) + '</td>' +
            '<td>' + esc(l.category) + '</td>' +
            '<td>' + esc(l.city) + '</td>' +
            '<td>' + esc(l.score) + '</td>' +
            '<td>' + esc(l.stage) + '</td>' +
            '<td>' + esc(l.reason) + '</td>' +
            '<td>' + esc(l.source_url) + '</td>' +
            '<td>' + esc(l.insight || '') + '</td>' +
            '<td>' + esc(l.audit || '') + '</td>' +
            '<td>' + (l.demo ? 'DEMO' : 'REAL') + '</td>' +
            '<td><div class="actions">' + actions + '</div></td>' +
            '</tr>';
        }).join('');
      }

      var q = document.getElementById('queue-list');
      if (!data.messages.length) {
        q.innerHTML = '<article><span class="muted">No outreach messages queued yet.</span></article>';
      } else {
        q.innerHTML = data.messages.map(function (m) {
          var btns = '';
          if (m.status === 'draft' || m.status === 'approved') {
            if (!m.demo && m.channel !== 'manual') {
              btns += '<button type="button" data-approve="' + esc(m.id) + '">Approve</button>';
              btns += '<button type="button" data-compose="' + esc(m.id) + '">Compose link</button>';
            }
          }
          return '<article>' +
            '<div class="article-head">' +
            '<strong>#' + esc(m.id) + ' · ' + esc(m.company) + ' · ' + esc(m.channel) + ' · ' + esc(m.sender_profile) + ' · ' + esc(m.status) + '</strong>' +
            '<div class="actions">' + btns + '</div>' +
            '</div>' +
            '<p>' + esc(m.body) + '</p>' +
            '<div id="compose-' + esc(m.id) + '"></div>' +
            '</article>';
        }).join('');
      }
    } catch (err) {
      showStatus(err.message, true);
    }
  }

  document.getElementById('btn-mode-real').addEventListener('click', function () { setMode('real'); });
  document.getElementById('btn-mode-demo').addEventListener('click', function () { setMode('demo'); });

  document.getElementById('btn-run-cycle').addEventListener('click', async function () {
    try {
      var res = await api('/api/cycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: currentMode }),
      });
      showStatus('Cycle complete: ' + JSON.stringify(res), false);
      refresh();
    } catch (err) { showStatus(err.message, true); }
  });

  document.getElementById('btn-load-demo').addEventListener('click', async function () {
    try {
      var res = await api('/api/demo', { method: 'POST' });
      showStatus('SIMULATED ONLY: ' + JSON.stringify(res), false);
      setMode('demo');
    } catch (err) { showStatus(err.message, true); }
  });

  document.getElementById('btn-doctor').addEventListener('click', async function () {
    try {
      var res = await api('/api/doctor');
      document.getElementById('doctor-panel').style.display = 'block';
      document.getElementById('doctor-output').textContent = JSON.stringify(res, null, 2);
    } catch (err) { showStatus(err.message, true); }
  });

  document.getElementById('form-import').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      var csv = document.getElementById('import-csv').value;
      var withConsent = document.getElementById('import-with-consent').checked;
      var res = await api('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: csv, withConsent: withConsent }),
      });
      showStatus('Imported ' + res.imported + ' new records; ' + res.consented + ' consent records.', false);
      setMode('real');
    } catch (err) { showStatus(err.message, true); }
  });

  var kindSel = document.getElementById('action-kind');
  var subSel = document.getElementById('action-sub');
  kindSel.addEventListener('change', function () {
    var k = kindSel.value;
    var opts = {
      reply: ['email', 'whatsapp', 'manual'],
      consent: ['email', 'whatsapp'],
      status: ['meeting_booked', 'closed_won', 'closed_lost', 'later', 'needs_review'],
      bant: ['budget', 'authority', 'need', 'timeline'],
    }[k];
    subSel.innerHTML = opts.map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('');
  });

  document.getElementById('form-action').addEventListener('submit', async function (e) {
    e.preventDefault();
    var kind = kindSel.value;
    var id = Number(document.getElementById('action-lead-id').value);
    var sub = subSel.value;
    var text = document.getElementById('action-text').value;
    try {
      var res;
      if (kind === 'reply') {
        res = await api('/api/leads/' + id + '/reply', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: sub, body: text, mode: currentMode }),
        });
      } else if (kind === 'consent') {
        res = await api('/api/leads/' + id + '/consent', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: sub, proof: text, mode: currentMode }),
        });
      } else if (kind === 'status') {
        res = await api('/api/leads/' + id + '/status', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stage: sub, proof: text, mode: currentMode }),
        });
      } else {
        res = await api('/api/leads/' + id + '/bant', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dimension: sub, proof: text, mode: currentMode }),
        });
      }
      showStatus('Recorded: ' + JSON.stringify(res), false);
      refresh();
    } catch (err) { showStatus(err.message, true); }
  });

  document.addEventListener('click', async function (e) {
    var target = e.target;
    if (!(target instanceof HTMLElement)) return;
    try {
      if (target.dataset.stop) {
        await api('/api/leads/' + target.dataset.stop + '/stop', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: currentMode }),
        });
        showStatus('Suppressed lead #' + target.dataset.stop, false);
        refresh();
      } else if (target.dataset.approve) {
        await api('/api/messages/' + target.dataset.approve + '/approve', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: currentMode }),
        });
        showStatus('Approved message #' + target.dataset.approve + ' (not sent)', false);
        refresh();
      } else if (target.dataset.compose) {
        var data = await api('/api/messages/' + target.dataset.compose + '/compose?mode=' + encodeURIComponent(currentMode));
        var box = document.getElementById('compose-' + target.dataset.compose);
        box.innerHTML = '<div class="compose-box"><a class="btn" href="' + esc(data.url) + '">Open ' + esc(data.channel) + ' draft</a> <span class="muted">Compose only; never auto-sends.</span></div>';
      }
    } catch (err) { showStatus(err.message, true); }
  });

  refresh();
})();
</script>
</body>
</html>`;
}
