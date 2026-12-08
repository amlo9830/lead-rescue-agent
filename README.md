# chatbot/ — ALO Lead Rescue Product

Core product delivered to clients. Two components, one codebase, per-client config.

## Components

1. **Web chatbot widget** — embeddable JS widget on client sites (Claude-backed).
2. **Voice agent** — Vapi-hosted phone AI picks up missed calls. Qualifies, books, warm-transfers emergencies.

Same per-client knowledge base feeds both. No SMS / 10DLC / Twilio — Vapi owns telephony.

## Folder map

| Path | Purpose |
|------|---------|
| `api/` | Backend: Claude chat endpoint + Vapi webhook (end-of-call → lead log + notify). |
| `public/` | Static assets served by Vercel. `embed.js` = the drop-in widget script. |
| `lib/` | Shared server helpers (config + prompt loading). |
| `prompts/` | System prompt + qualification flow + KB template (markdown). |
| `config/` | Per-client JSON (services, hours, service area, pricing, Vapi assistant ID). |
| `.env.example` | API keys schema. Never commit real keys. |
| `package.json` | Deps + scripts. |

## Local dev

```bash
cd chatbot
cp .env.example .env
# fill ANTHROPIC_API_KEY, VAPI_API_KEY, VAPI_WEBHOOK_SECRET, NOTIFY_WEBHOOK_URL
npm install
npm run dev        # runs `vercel dev` on :3000
```

Endpoints:
- `POST /api/chat/:slug`          — web widget backend
- `POST /api/webhook/vapi/:slug`  — Vapi end-of-call webhook
- `GET  /api/healthz`             — health check
- `GET  /embed.js`                — widget script (served from `public/`)

## Deploy

```bash
npm run deploy        # preview
npm run deploy:prod   # production
```

Single Vercel project serves API + widget. Bind a custom domain and point the embed script at it.

## Create Vapi assistant for a client

```bash
# from repo root
node tools/create-vapi-assistant.mjs <slug>
```

Buys nothing. Creates assistant from prompt + client config, writes `voice.assistant_id` back to `chatbot/config/<slug>.json`. Then buy number in Vapi dashboard and attach.

## Per-client deploy flow

1. `cp -r clients/_template clients/<slug>/`.
2. Fill `clients/<slug>/config.json` + `knowledge-base.md`.
3. Create Vapi assistant from KB → save `assistant_id` to config.
4. Buy Vapi phone number (local DC area code) → save `phone_number_id`.
5. Point Vapi assistant `serverUrl` → `https://<api>/webhook/vapi/<slug>`.
6. Forward client's business line to Vapi number on miss.
7. Install widget on their site (drop-in script tag).
8. Confirm end-to-end: test call → voice agent → lead logged + dispatcher notified.

## Stack decision

**MVP:** custom web widget (Claude Haiku 4.5 direct) + Vapi voice agent. Ships day one. No carrier registration blocker.

**Scale:** keep stack, swap Vapi for self-hosted voice (Retell OSS / LiveKit) only if margin math demands it.

Current: MVP.

## Dependencies (planned)

- `@anthropic-ai/sdk` — Claude API (web chat)
- Vapi — voice agent (REST API, no SDK needed; configured via dashboard)
- `@cal.com/sdk` — booking
- `express` or Next.js API routes — backend
- `zod` — config validation

## Daycare booking agent (vertical: "daycare")

Texting + website chat; books tours, sends consented reminders/follow-ups/review requests. No calls.

| Path | Purpose |
|------|---------|
| `lib/agent.js` | Shared engine: Claude tool loop (`get_tour_slots`, `book_tour`, `cancel_tour`, `capture_lead`), booking guard, reply cleanup |
| `lib/slots.js` | Tour slot math in the center's time zone (DST-safe) |
| `lib/calendar.js` | Google Calendar adapter + in-memory fake |
| `lib/sms.js` | Twilio send, signature check, STOP/START/HELP, quiet hours (9am-8pm local) |
| `lib/messages.js` | Fixed compliance wording (consent Exhibit A, reminders, follow-ups, review ask) |
| `lib/jobs.js` | Scheduled texts runner + mark enrolled/closed |
| `lib/store.js` | Upstash Redis or in-memory store |
| `api/sms/[slug].js` | Twilio inbound webhook |
| `api/cron/jobs.js` | Daily cron (14:00 UTC) that sends due texts |
| `api/bookings/[slug].js` | Director: list tours, mark enrolled/closed (Basic auth) |
| `config/daycare-agent-template.json` | Per-center settings; `config/demo-daycare.json` = demo center |

Tests (offline): `node --test tests/daycare_agent.test.js`
