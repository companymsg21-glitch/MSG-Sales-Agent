# API keys and cost guide

All secret values belong in the **.env** file. It is never included in the ZIP with real secrets. Never paste API keys into a chatbot, a public repo, screenshot, CSV, or terminal transcript. Select an eligible free account/model or set a provider budget limit before using a cloud service. Free quotas and access vary and can disappear; no service is represented as unlimited.

| Function | Optional integration | Zero-key / low-cost alternative |
|---|---|---|
| Discovery | Authorized HTTPS Overpass endpoint | Local licensed CSV / OpenStreetMap JSON export |
| Qualification | Deterministic local Python rules | Same, no charges |
| LLM research / draft | Gemini API or an OpenAI-compatible provider | Rules + fixed templates; less personalized, no AI inference |
| Email | TLS SMTP with provider credentials | Open an approved manual email draft with default mail application |
| Reply ingestion | IMAP TLS mailbox credentials | Manual import of actual reply |
| WhatsApp | Official Cloud API; approved template | Open a single opted-in WhatsApp composition link and send manually |
| Booking | Your existing booking link | Manually confirm a meeting |
| Storage and dashboard | SQLite + local HTML | Same, no charges |

## 1. AI model (optional)

No model is hardcoded, because model identifiers and free-tier availability can change. Pick an available model in your account dashboard.

### Gemini
Get key: https://aistudio.google.com/apikey  
Pricing: https://ai.google.dev/gemini-api/docs/pricing  
Model list: https://ai.google.dev/gemini-api/docs/models

```ini
LLM_PROVIDER=gemini
GEMINI_API_KEY=YOUR_ACTUAL_KEY
GEMINI_MODEL=YOUR_AVAILABLE_MODEL_ID
ALLOW_CLOUD_AI=true
AI_RESEARCH=true
DRAFT_MODE=ai_review
LLM_CALL_LIMIT=20
```

The program calls the Gemini generateContent REST endpoint, with x-goog-api-key header. API errors produce local template fallback and an event; there is no failover to a paid key.

### Compatible providers: Groq or OpenRouter
Groq: https://console.groq.com/keys and https://console.groq.com/docs/openai  
OpenRouter: https://openrouter.ai/keys and https://openrouter.ai/collections/free-models/

```ini
LLM_PROVIDER=compatible
COMPATIBLE_BASE_URL=https://api.groq.com/openai/v1
COMPATIBLE_API_KEY=YOUR_ACTUAL_KEY
COMPATIBLE_MODEL=YOUR_AVAILABLE_MODEL_ID
ALLOW_CLOUD_AI=true
AI_RESEARCH=true
DRAFT_MODE=ai_review
```

For OpenRouter, use base URL https://openrouter.ai/api/v1, your OpenRouter key, and a currently available free model ID if you want to avoid paid inference. Do not select auto-routing or fallback models if cost is a concern. Confirm pricing, quotas and terms in the provider account. Other OpenAI-compatible providers may need different payload support and have not been live-tested.

LLM_CALL_LIMIT is per cycle, not a monthly quota. The rules-only mode is default. Personal phone/email, private replies and consent proofs are not sent to the LLM. Public business name/location and recorded evidence may be processed with your permission. Review provider data-use terms before enabling.
For unattended opted-in template email with AI research notes, use DRAFT_MODE=template (the AI notes do not control sending).

## 2. Discovery

```ini
DISCOVERY_PROVIDER=csv
CSV_PATH=data/leads.csv
```

No paid service; periodically replace or update the authorized CSV. The example is empty.

If you have an allowed OpenStreetMap Overpass JSON data export:
```ini
DISCOVERY_PROVIDER=osm_json
OSM_JSON_PATH=data/osm.json
OSM_CATEGORY=salon
```

For an authorized Overpass instance whose usage policy permits your commercial use:
```ini
DISCOVERY_PROVIDER=overpass
OVERPASS_URL=https://your-authorized-instance.example/api/interpreter
OVERPASS_BBOX=south,west,north,east
OSM_CATEGORY=salon
OSM_CONTACT_EMAIL=your-contact@example.com
```

Replace placeholder endpoint and bounds. Supported categories: salon, bakery, clinic, restaurant, coaching. The program makes one bounded query per cycle, retrieves at most 100 elements, adds up to MAX_BATCH new records, and never assumes an unlisted website is absent. No public instance is silently hardcoded. Public servers have differing terms; do not use an OSM community-only host for commercial prospecting. A local licensed export is the no-key alternative, subject to ODbL obligations: https://www.openstreetmap.org/copyright. See https://wiki.openstreetmap.org/wiki/Overpass_API for endpoint rules. OSM listings are incomplete and cannot guarantee leads, phone numbers, emails, or consent.

Optional website observation: WEBSITE_AUDIT=true and WEBSITE_AUDIT_LIMIT=5. The agent checks only imported website URLs, honors known robots restrictions and avoids private-network addresses. A partial page sample or network error is an observation, not proof of a business defect. Do not use this local tool as a public/untrusted web service.

## 3. SMTP email

Configure a mailbox/provider permitted to send these opted-in communications. No Gmail API key is required for SMTP. For an eligible Gmail account, an app password may be available after enabling 2-Step Verification; Google recommends more secure sign-in methods where supported. See https://support.google.com/accounts/answer/185833 and https://support.google.com/mail/answer/7126229

```ini
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_MODE=starttls
SMTP_USER=YOUR_MAILBOX
SMTP_PASSWORD=YOUR_APP_PASSWORD
FROM_EMAIL=YOUR_AUTHORIZED_SENDER
REPLY_TO=YOUR_MONITORED_MAILBOX
```

For existing MSG domain email use your authorized SMTP service and verified domain sender. For Brevo, obtain SMTP credentials under SMTP & API; an SMTP key is different from a REST API key. See https://developers.brevo.com/docs/smtp-integration. Brevo's transactional relay is not an unrestricted cold-marketing channel; follow its permitted use and appropriate marketing features. This integration does not guarantee that a provider will accept or deliver a message.

Read-only reply monitoring, after checking mailbox permissions:
```ini
IMAP_HOST=imap.gmail.com
IMAP_USER=YOUR_MAILBOX
IMAP_PASSWORD=YOUR_ELIGIBLE_APP_PASSWORD
```

Only recent messages matching uniquely identified, previously contacted leads are processed. Classification is heuristic. Verify identity and intent before binding commitments. The manual reply command is a no-credential alternative.

## 4. WhatsApp

Your current Meta onboarding issue is not repaired by this project. The official Cloud API connector is optional until you have a working account, phone-number ID, token and approved template.

```ini
WA_ACCESS_TOKEN=YOUR_TOKEN
WA_PHONE_NUMBER_ID=YOUR_NUMBER_ID
WA_API_VERSION=YOUR_SUPPORTED_VERSION
WA_TEMPLATE_NAME=YOUR_APPROVED_TEMPLATE
WA_TEMPLATE_LANGUAGE=en_US
```

Get details at https://developers.facebook.com/docs/whatsapp/cloud-api/ and review https://business.whatsapp.com/policy. Configure a zero-variable, approved template and select a legitimate contact with documented WhatsApp opt-in. The official provider sends its approved template, not free-form draft text. Account setup, template approval, pricing and restrictions vary. No inbound WhatsApp webhook is included; use manual reply import until you implement a verified authenticated webhook.

Without Cloud API: use the compose command for an opted-in lead, manually verify recipient and message, and send yourself. The project does not use PyAutoGUI to bypass API controls, automate browser clicks, mass-message strangers, or evade platform enforcement.

## 5. Explicit enablement of bounded real delivery

After obtaining consent, reviewing the intended template and checking your sender/provider configuration:
```ini
LIVE_SEND=true
CAMPAIGN_APPROVED=true
AUTO_SEND=true
DAILY_SEND_CAP=10
DAILY_FOLLOWUP_CAP=3
MIN_FOLLOWUP_HOURS=48
```

Start with dry run: py -3 main.py run --once. Inspect queue. Only then choose py -3 main.py run --live. Changing these flags does not authorize recipients without consent or AI-generated drafts without review. Stop marketing follow-ups after opt-out. Handle any provider delivery failure manually; do not rotate accounts or identities to evade caps.


## V1.2 multiple authorized senders

See [MULTI_CHANNEL_SETUP.md](MULTI_CHANNEL_SETUP.md). In multi-sender mode the base SMTP/WhatsApp secrets are not inherited by named profiles, and global daily caps are not multiplied by account count.
