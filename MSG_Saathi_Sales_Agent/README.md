# MSG Saathi Sales Agent — V1.2 (Multi-Channel Router · MX Linux + Windows)

**Local-first, bounded AI SDR / CRM | MX Linux / Debian and Windows-friendly Python implementation**

Goal: discover authorized public-business prospects, record evidence, score opportunities, prepare outreach, monitor contact replies, schedule bounded follow-ups, and surface real meeting/paid-deal outcomes. Designed for an Intel i3 / 4 GB RAM laptop with hosted AI inference. No Docker, Node, Rust, GPU, local model or third-party Python package is required.

## Important status

This is an implemented integration prototype, not a production-certified sales service. It integrates SalesGPT's conversation-stage definitions and adapts the B2B SDR workflow and OpenCloser local SQLite CRM architecture into one lightweight Python application. It is **not** a full monorepo merge of all original frontend, voice, telephony, and channel integrations. Selected upstream source references and their licenses are included in `third_party/`.

The offline workflow and mocked delivery tests pass. Live API credentials were not supplied and no remote email/WhatsApp was sent. MX Linux and Windows compatibility on the user's actual laptop, network-source availability, performance with cloud services and model/provider compatibility require your live smoke test.

No software can guarantee ten signed, paid clients per hour. The pipeline target is **1,000 new candidate records/hour** for screening, and **10 newly qualified, non-demo prospects/hour** if enough legitimate fresh data is available. A qualified prospect may never reply. A real paid deal is never inferred from a score or generated message.

## MX Linux quick start (recommended for your laptop)

Open a terminal in the extracted project directory. Run:

```bash
python3 --version
bash start_demo.sh
bash setup_linux.sh
bash run_once.sh
bash start_agent.sh
```

Use a Python 3.9+ interpreter. No pip install required. If Python is missing, install the distribution's Python package (see docs/MX_LINUX.md). The launchers do not install packages or alter your system. The agent works in a normal terminal, including on MX Linux using SysVinit, without assuming systemd.

The high-volume benchmark uses only synthetic prospect records. It never sends messages and does not prove a source can supply 1,000 fresh leads per hour.

```bash
python3 benchmark.py --count 1000
```

## Windows local smoke test

1. Extract this ZIP into a normal folder such as `E:\MSG-Sales-Agent`. Do not put secrets in a shared folder.
2. Install Python 3.9+ (3.12 recommended) from https://www.python.org/downloads/windows/ and enable the Windows Python launcher. If `py` does not exist, replace `py -3` with your existing `python` command.
3. Double-click **Start_Demo.bat**. It creates a separate simulated database and opens the demo dashboard.
4. Copy `.env.example` to **.env** (it must be named exactly .env; not .env.txt).
5. Copy `data/leads.example.csv` to `data/leads.csv` and supply actual authorized data. The included demo dataset is fictional and cannot be contacted.
6. Double-click **Run_Once.bat** to process actual records once and open the local dashboard.

PowerShell alternative:

```powershell
Copy-Item .env.example .env
Copy-Item data/leads.example.csv data/leads.csv
py -3 main.py doctor
py -3 main.py demo
py -3 main.py run --once
py -3 main.py dashboard --open
```

Do NOT run the first two Copy-Item commands again if you already configured those files.

## V1.2: Multiple authorized business senders

This version supports up to 15 explicitly configured, purpose-specific sender profiles. For example, separate sales, agency-partner and customer-enquiry inboxes may be used. Authorized official WhatsApp business numbers also have separate profiles. Each lead/channel has a persistent sender route, and there is one global delivery cap, contact suppression and delivery history. The system never rotates senders to bypass restrictions, and missing/ambiguous routes remain pending. No voice or ElevenLabs integration is present.

Read [MULTI_CHANNEL_SETUP.md](docs/MULTI_CHANNEL_SETUP.md) to configure sender profiles and optional category-based routing.

## Your daily workflow

```powershell
py -3 main.py run
```

The default loop runs every 15 minutes and screens up to 1,000 new authorized candidate records per cycle. Actual discovery availability and LLM quotas may be limiting. Sending remains separately limited and opt-in only. It scans the configured source, deduplicates businesses, optionally performs a tiny website audit or cloud-based research suggestion, qualifies and drafts, reads known-contact replies if IMAP is configured, and queues follow-ups. Report and CSV are regenerated each completed cycle. Ctrl+C stops it. Leave laptop awake with power connected; sleep, network loss and provider quotas stop or slow real work.

To view the current pipeline:

```powershell
py -3 main.py list
py -3 main.py queue
py -3 main.py metrics
py -3 main.py dashboard --open
py -3 main.py export
```

Refresh/reopen `data/report.html` to see the latest report. Dashboard is read-only, locally generated HTML, not a deployed SaaS. CSV export excludes contacts/consent and simulated data.

## What the agents do

| Stage / agent | Implemented |
| --- | --- |
| Prospecting | CSV / local OSM JSON / authorized Overpass API from one bounded category and region; public listing source retained |
| Research | Optional minimal public-site observation, website-listing evidence and Gemini or compatible LLM public-facts research notes |
| Qualification | Deterministic explainable ICP score; source and evidence required; optional observed BANT facts |
| Sales assistant | SalesGPT stages and optional AI-reviewed personalized draft; approved standard templates for autonomous sending to opted-in contacts |
| Delivery | SMTP with TLS or official WhatsApp Cloud API template; compose-only mail/wa.me for manual handling |
| Follow-up | One bounded email reminder to opted-in contacts, minimum 48h by default, blocked after reply or opt-out |
| Reply handling | Read-only IMAP for known contacted leads; manual reply import; classify interest, later, quote review, opt-out |
| Booking | Configured booking link included in permitted messages. A booked meeting must be independently confirmed and recorded |
| Closing | Human approval on terms, quotations, discount, payment and verified deal outcome; no fake closure metrics |
| CRM / Analytics | Durable SQLite, message queue, event log, source evidence, dedup, separate funnel metrics and export |

## Lead starting point

For MSG Saathi, a useful first niche is salons, skincare studios or marketing agencies hiring developers for white-label work. Use records with legitimate evidence, not guessed data. The `website_unlisted` flag means only that one source omitted its website, not that the company has none. Do not present it as proof in outreach.

CSV columns:

```csv
company,city,category,website,source_url,signal,evidence,email,phone,consent_email_proof,consent_wa_proof
```

- `source_url`: real, verifiable source URL. `evidence`: concise factual observation or reference.
- `signal`: `website_unlisted`, `website_listed`, `website_issue_verified`, `hiring_developer_verified`, `requested_demo`, or `requested_quote`. The last four must correspond to genuine recorded evidence.
- `phone`: international E.164-style number including "+"; supply only appropriate business contact information.
- Contact availability does **not** mean permission to message.
- Use `--with-consent` only for a CRM export whose consent proof you have validated, e.g. an opted-in demo inquiry, including time, source, channel and scope. The application does not independently verify that proof.

```powershell
py -3 main.py import data/leads.csv
# For a verified consent-export ONLY:
py -3 main.py import data/leads.csv --with-consent
```

## Delivery setup: defaults are intentionally safe

See [API_SETUP.md](docs/API_SETUP.md). By default no external message is sent and no paid API is called. After validating your data and approved campaign, you can enable approved-template email automation on opted-in contacts by configuring SMTP and the three explicit switches in .env. Individually review AI-generated persuasive outreach and do not authorize commitments without review. WhatsApp API delivery uses the template configured in Meta; no arbitrary AI text is sent via that API.

```powershell
py -3 main.py consent 1 email "Verified opt-in form; 2026-12-19; email demo updates"
py -3 main.py queue
py -3 main.py approve 1
py -3 main.py compose 1
```

The compose command merely opens a draft on the operator's machine. It does not click Send. Replace example IDs and proof with the actual IDs and evidence from your CRM. For real sending, after verifying configuration and campaign consent, use `py -3 main.py send --live` for a bounded queue, or `py -3 main.py run --live` for continuous operation. Default caps are 10 sends/day and 3 follow-ups/day. These are maximums, not volume targets.

## Replies and actual sales outcomes

```powershell
py -3 main.py reply 1 email "Yes, I would like to see a demo" --ref reply-actual-id
py -3 main.py bant 1 need --proof "Client confirmed they need an appointment booking website"
py -3 main.py status 1 meeting_booked --proof "Confirmed calendar booking reference ABC"
py -3 main.py status 1 closed_won --proof "Payment received and receipt reference XYZ"
py -3 main.py stop 1
```

These are illustrative, not real proof. Use the actual reply/event/receipt. A recipient's opt-out suppresses the matching contact across duplicate company records. Price or discounts are routed to needs_review rather than invented. The CRM does not charge money, create contracts, call numbers, or confirm unpaid deals. No cold calling or automated WhatsApp Web clicks.

## Testing and troubleshooting

```powershell
py -3 -m unittest discover -s tests -v
py -3 main.py doctor
```

- If there are zero leads, make sure the configured source has data; the sample header is intentionally empty.
- If the API fails, no false leads are created; the cycle logs source/model error categories and continues. Review dashboard and `events` / `runs` in your local database. 
- If a delivery is uncertain (e.g. connection lost after sending), it is not retried automatically. Verify at your mailbox/provider before taking any action.
- If you need a fresh demo database, close the agent and remove only `data/demo.sqlite3*` (not your real CRM database).
- Do not expose the .env, database, or local dashboard to the internet. Keep backups and limit access.
- This software is not a promise of legal/marketing compliance. Follow provider terms, sender rules and applicable privacy/marketing requirements.

Read [TODAY_PLAN.md](docs/TODAY_PLAN.md) and [INTEGRATION.md](docs/INTEGRATION.md) before real outreach.
