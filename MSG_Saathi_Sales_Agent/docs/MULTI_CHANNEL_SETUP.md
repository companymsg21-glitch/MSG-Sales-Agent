# Multi-channel sender router — V1.2

This setup supports multiple legitimate business inboxes and official WhatsApp business senders, including configurations with 6–7 email and 5–6 WhatsApp profiles if you genuinely have that many authorized, purpose-specific senders.

It is NOT a bulk unsolicited messaging or account-rotation system. Multiple accounts do not make it permissible to contact unknown people or evade limits. There is one shared cap across all profiles in this CRM, one opt-out list, and one initial offer per known company record. No automatic switching on failure. Never repurpose family members' personal accounts without their informed permission and platform approval.

Gmail policies prohibit spam and unsolicited commercial mail: https://support.google.com/mail/answer/16734397. Gmail's numeric send limits are safety limits, not outreach permission. WhatsApp policy: https://business.whatsapp.com/policy. Use an official connected business number with actual relevant opt-in; no browser automation, device identity changes or unofficial WhatsApp API.

## Setup on MX Linux

```bash
bash setup_linux.sh
cp data/sender_profiles.example.json data/sender_profiles.json
nano data/sender_profiles.json
nano .env
```

The example profiles are sales, agency/referral partners, and opted-in WhatsApp customer enquiries. In .env:

```ini
MULTI_SENDER=true
SENDER_PROFILES_PATH=data/sender_profiles.json
AUTO_ASSIGN_ROUTES=false
```

Each profile requires a unique ID, channel (email or whatsapp), uppercase environment prefix, and purpose. Add only actual business accounts. The JSON contains no secrets. Cap is 15 profiles.

A profile like:
```json
{"id":"partners","channel":"email","prefix":"PARTNERS","purpose":"Partner inquiries","categories":["agency","marketing agency"]}
```

requires these keys in .env (values from your authorized provider):
```ini
PARTNERS_SMTP_HOST=
PARTNERS_SMTP_PORT=587
PARTNERS_SMTP_MODE=starttls
PARTNERS_SMTP_USER=
PARTNERS_SMTP_PASSWORD=
PARTNERS_FROM_EMAIL=
PARTNERS_REPLY_TO=
PARTNERS_IMAP_HOST=
PARTNERS_IMAP_USER=
PARTNERS_IMAP_PASSWORD=
```

All prefixes use the same field names. For Gmail, eligible accounts can use their provider-issued app passwords where permitted; this project does not configure OAuth. Keep credentials private. MX Linux launchers work without Node, Docker or Rust.

A WhatsApp profile like:
```json
{"id":"support-wa","channel":"whatsapp","prefix":"SUPPORT_WA","purpose":"Customers who opted in to WhatsApp","categories":["salon","bakery"]}
```

uses:
```ini
SUPPORT_WA_WA_ACCESS_TOKEN=
SUPPORT_WA_WA_PHONE_NUMBER_ID=
SUPPORT_WA_WA_API_VERSION=
SUPPORT_WA_WA_TEMPLATE_NAME=
SUPPORT_WA_WA_TEMPLATE_LANGUAGE=en_US
```

You must already have a working official WhatsApp Cloud API business number, a supported API version, and approved zero-variable template. Your Meta onboarding issue is not bypassed. Multiple personal WhatsApp numbers alone do not enable official send capability. Actual provider cost and limitations apply. Without active Cloud API, use the manual compose function for an opted-in recipient.

## Explicit assignment

```bash
python3 main.py list
python3 main.py route 12 email sales
python3 main.py queue
```

Here 12 is an example actual lead ID; use the ID from your own CRM. Each lead/channel has a persistent route. To avoid assigning each record manually, set AUTO_ASSIGN_ROUTES=true and add explicit category lists to appropriate profiles. The router assigns the uniquely matching channel/category profile. Overlapping categories within a channel or missing matches are held for review. It does not distribute based on daily volume, availability of alternate accounts or failed sends.

## Shared control and follow-ups

The original LIVE_SEND, CAMPAIGN_APPROVED, AUTO_SEND, DAILY_SEND_CAP and DAILY_FOLLOWUP_CAP still apply to all profiles combined. Default is 10 approved sends/day, without multiplying the cap per account. No sending if consent/opt-out conditions fail. No automatic retry after uncertain delivery and no automatic switching to another sender. When both channels have opt-ins, email is chosen first by the draft creator; the agent does not automatically blast both.

Run:
```bash
python3 main.py run --once
python3 main.py dashboard
python3 main.py poll
```

The queue and dashboard display sender attribution after a delivery attempt; before that, the state may display primary until the actual sender is resolved. The poll command reads configured, uniquely matched previously contacted inbox conversations. Replies remain local; classification can be wrong and is not evidence of a sale.

Live delivery remains explicitly opt-in. After consent and provider setup, use the existing instructions in API_SETUP.md. No actual email/WhatsApp accounts or provider credentials were connected or tested during development. No ElevenLabs integration was added.

## Today's conversion strategy

Prioritize actual customers who asked for details, warm referrals and agency partners with genuine service needs. Use a short demonstration and ask to discuss requirements. Automated queue health and response rates are useful, but only the recipient's choices determine whether you close a real deal.
