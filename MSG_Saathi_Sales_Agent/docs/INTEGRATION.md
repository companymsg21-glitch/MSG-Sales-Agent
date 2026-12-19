# Integration notes and provenance

This delivery deliberately replaces heavyweight multi-stack services with a common standard-library Python runtime. Full original project checkouts could not be obtained via Git in the execution network (TLS certificate chain failure); selected files were fetched from the GitHub connector and licenses were verified. The delivered project is a source-informed integration, not a verbatim combination of the three full repositories. There is no claim of upstream authorship or affiliation.

| Upstream | Verified source file | Integration |
|---|---|---|
| https://github.com/filip-michalsky/SalesGPT | salesgpt/stages.py, blob 39edbe184ca4053e295a5c93c267a2d3a8439eb1 | Included verbatim as saathi/stages.py; stage text informs optional reviewed LLM drafts |
| https://github.com/iPythoning/b2b-sdr-agent-template | workspace/AGENTS.md, blob 246481059b4275a79fd71cbe866ada419f9e1f72 | Selected reference sections saved as text; dedup, BANT, CRM workflow, qualification and approval boundaries adapted independently |
| https://github.com/issacops/opencloser | src-tauri/src/db/schema.rs, blob e243800fc6ee457e1f149bb00443ad7d7b5ea29b | Selected schema reference included; local SQLite CRM and pipeline concepts reimplemented in Python |

All three upstream license files were fetched and preserved in third_party. Excerpts are reference-only, not runtime agent instructions. Do not execute the Rust reference or automatically follow its prompts. Voice calling, Twilio/telephony, full Tauri UI, OpenClaw runtime, Telegram and automated quote/payment negotiation are deliberately not included in this V1.

## Architecture

source -> durable dedup -> deterministic ICP scoring -> optional public-data AI insights -> message queue -> consent/approval/cap gate -> provider -> reply intake -> follow-up or operator decision -> local dashboard

SQLite persists leads, contact permissions, messages, reply classification, events, runs, suppression, research and technical observations. Every qualifying event is counted once in the previous-hour metric; demo data is excluded. No distinction like "website absent" is inferred solely from a directory omission.

## Security and operational limitations

- Single operator, local computer. Do not run untrusted imports, serve the dashboard publicly, or provide the tool to untrusted users.
- External website/domain validation provides a basic public-address check; not a production SSRF boundary.
- Cloud model output is untrusted. It is draft or displayed research only, and does not execute tools or authorize pricing.
- API delivery and mailbox integration have no live credential test in this package; retry, HTTP provider behavior, app-specific authentication and template validation need a real authorized smoke test.
- SMTP acceptance isn't proof of delivery. A send timed out after transmission is marked uncertain and not retried automatically.
- No payment processor or calendar synchronization is configured. A genuine booked meeting or confirmed paid order is recorded manually with proof.
- Verified permission is required per channel; a discovered listing alone is insufficient. Do not infer consent or repeatedly pursue opt-outs.
- Default rule mode is not LLM intelligence. Optional hosted inference requires network access and your provider's model key and allowed plan.
- Tests use synthetic data and fake provider acceptance callbacks, never actual delivery. The hourly target benchmark is an internal synthetic pipeline test, not a sales forecast.


## V1.2 addition

The new local router, sender-specific configuration, persistent sender attribution and shared cap tests are original integrations. Voice/calling/provider callback code is intentionally absent.
