# MoneyMate

**Your Personal Finance Manager on WhatsApp.** Record expenses and income by
chatting, ask questions about your money, set budgets and goals, and receive
detailed Excel/PDF reports — all inside WhatsApp. No app, no dashboard.

> **Status:** all nine milestones implemented and tested (387 Node + 81 Python
> tests, load-tested) and running live against a real Meta WhatsApp number. No
> AI service is needed: message understanding is a built-in rules engine, and
> receipt photos / UPI screenshots are read by local OCR (OpenAI is an optional
> plug-in). See [docs/ROADMAP.md](docs/ROADMAP.md)
> and [docs/TESTING.md](docs/TESTING.md#6-pending-live-verification-needs-credentials).

## What it does

| Say / send                                                                                                                              | MoneyMate                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| "Paid 200 to groceries" · "Got 20k from my internship" · "Yesterday 100 on snacks and 60 on tea"                                        | Records it (category, date, description) with an ↩️ Undo button                                                                               |
| Your whole day in one message, one item per line (`groceries 200` / `lunch 150` / `auto 60` …; start with "Yesterday" to date them all) | One transaction per line, one summary reply, one Undo for the batch                                                                           |
| "Spent on petrol"                                                                                                                       | Asks how much - never invents an amount                                                                                                       |
| "Paid dad 2000" · a re-sent list                                                                                                        | Shows what it understood and asks for confirmation first                                                                                      |
| A receipt photo · a PhonePe / Google Pay / Paytm screenshot                                                                             | Read locally (no AI service): amount, payee, date, UTR - then asks you to confirm. Caption it (or reply) "ice cream" to label what it was for |
| Voice notes                                                                                                                             | Optional (needs `AI_PROVIDER=openai`); otherwise asks you to type it                                                                          |
| `/hourly on` · `/hourly 9-21` · `/hourly off`                                                                                           | An hourly "anything to log?" nudge in your waking hours; skipped when you were active that hour                                               |
| `/menu`                                                                                                                                 | All settings with their current values; tap one to switch it on/off or see how to change it                                                   |
| "Transferred 5000 to my savings account" · "Got a refund of 500"                                                                        | Linked transfer legs / refunds, never counted as income or spending                                                                           |
| "change category to Groceries" · "actually it was 250" · "undo"                                                                         | Corrects or removes, with an audit trail                                                                                                      |
| "How much did I spend this month?" · "biggest expense?" · "compare with last month"                                                     | Exact, decimal-safe answers from the ledger                                                                                                   |
| "Set my food budget to 5000"                                                                                                            | Monthly budget; alerts once each at 50 / 80 / 100 %                                                                                           |
| "My rent is 15000 every month on the 1st"                                                                                               | Reminder-first recurring payment (or auto-record)                                                                                             |
| "Save 10000 for a laptop by June" · "Add 2000 to my laptop goal"                                                                        | Goal tracking with milestones                                                                                                                 |
| "Generate my December 2026 report in Excel" · "…from 01-11-2026 to 15-12-2026" · "…in PDF"                                              | Verified 8-sheet workbook / PDF statement delivered as a WhatsApp document                                                                    |
| "Where am I spending most?"                                                                                                             | Grounded insights (every number checked against your data)                                                                                    |
| /balance /today /week /month /income /expenses /history /categories /budget /goals /recurring /report /reports /undo                    | Instant commands (no AI)                                                                                                                      |
| /settings /currency /timezone /name /daily 21:00 /monthly /alerts /reminders /accounts /addaccount /addcategory                         | Preferences                                                                                                                                   |
| /privacy /export /delete /canceldelete                                                                                                  | Your data, your control                                                                                                                       |

## Processes

| Process            | Entry           | Role                                                                                                                       |
| ------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| API                | `src/server.ts` | `/webhooks/whatsapp` (verify + signed events) and `/health*`. Persists + enqueues only.                                    |
| Worker             | `src/worker.ts` | BullMQ consumers: inbound pipeline (registration, consent, commands), outbound sends, delivery statuses; recovery sweeper. |
| PostgreSQL / Redis | compose         | Data / queues, locks, rate limits.                                                                                         |

## Documentation

| Doc                                                      | Contents                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [PRD](docs/PRD.md)                                       | Product requirements, journeys, NFRs                                               |
| [Architecture](docs/ARCHITECTURE.md)                     | System architecture, module structure, WhatsApp flow, AI flow, report architecture |
| [Database](docs/DATABASE.md)                             | ERD, entities, DB-level invariants, indexes                                        |
| [Financial calculations](docs/FINANCIAL_CALCULATIONS.md) | Exact formulas for totals, refunds, transfers, balances, budgets                   |
| [Roadmap](docs/ROADMAP.md)                               | Milestones & external setup required                                               |
| [Configuration](docs/CONFIGURATION.md)                   | All environment variables                                                          |
| [Testing](docs/TESTING.md)                               | Strategy and test matrix                                                           |
| [Decisions](docs/DECISIONS.md)                           | Spec conflicts, gaps, and the decisions taken                                      |
| [Security](docs/SECURITY.md)                             | Threat model, control checklist, review findings, residual risks                   |

## Stack

Node.js 24 · TypeScript 6 (strict, ESM) · Express 5 · PostgreSQL 17 · Prisma 7 ·
Redis 7 / BullMQ 5 · Zod · Pino · Vitest · Docker. Reporting: Python 3.12 ·
FastAPI · openpyxl · ReportLab. AI: OpenAI API (structured outputs, tools,
transcription, vision) - optional; the default is a built-in deterministic rules engine.

## Local development

Prerequisites: Node.js ≥ 22.12 (24 recommended), Docker Desktop.

```bash
cp .env.example .env            # defaults work for local dev (mock WhatsApp + AI)
npm install                     # also runs `prisma generate`
docker compose up -d postgres redis reporting-service
npm run db:migrate:deploy       # apply migrations
npm run db:seed                 # system categories (idempotent)
npm run dev                     # API on http://localhost:47100
npm run dev:worker              # in a second terminal
curl localhost:47100/health/ready
```

### Chat with the bot locally (no Meta account needed)

The mock provider writes every reply to `WHATSAPP_MOCK_OUTBOX_FILE`.
`npm run simulate` posts a correctly signed webhook, exactly like Meta:

```bash
tail -f storage/mock-whatsapp-outbox.jsonl     # terminal 3: watch replies
npm run simulate -- --text "hi"                # consent prompt with buttons
npm run simulate -- --button consent:accept    # tap "I agree"
npm run simulate -- --text "/help"
npm run simulate -- --text "Spent 200 on lunch"
npm run simulate -- --text "Generate my report for this month"   # document appears in the outbox
npm run simulate -- --from 919812345678 --name "Ravi" --text "hello"   # another user
```

With `AI_PROVIDER=mock` the deterministic interpreter understands the spec's
example phrasings. Voice notes and receipt photos need real media, i.e. Meta +
OpenAI credentials (the test suite covers them with fixtures).

### Full stack in Docker

```bash
docker compose up -d --build    # postgres, redis, reporting-service, migrate (one-shot), backend, worker
docker compose ps
curl localhost:47100/health/ready
npm run simulate -- --text "hi"
docker compose exec worker cat storage/mock-whatsapp-outbox.jsonl
docker compose logs -f backend worker
```

### Scripts

| Command                                                 | Purpose                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm run up` (`scripts/start.sh [--build]`)             | Start everything on this Mac: Docker, services, tunnel, Meta webhook + WhatsApp alert |
| `npm run down` (`scripts/stop.sh`)                      | Stop the tunnel and containers (data kept)                                            |
| `npm run dev` / `npm run dev:worker`                    | API / worker in watch mode (tsx)                                                      |
| `npm run build` / `npm start` / `npm run start:worker`  | Compile to `dist/` / run compiled API / worker                                        |
| `npm run simulate -- --text "hi"`                       | Send a signed fake inbound message to the local API                                   |
| `npm run whatsapp:send-test -- --to <wa_id> ...`        | Send one real message via Meta (credential smoke test)                                |
| `npm run typecheck` · `npm run lint` · `npm run format` | Quality                                                                               |
| `npm test`                                              | Unit tests (integration auto-skip without `TEST_DATABASE_URL`)                        |
| `npm run test:integration`                              | PostgreSQL + Redis integration & E2E tests (see [Testing](docs/TESTING.md#4-running)) |
| `npm run test:reporting`                                | Python reporting-service tests (after creating its `.venv`)                           |
| `npm run lint:reporting`                                | Ruff lint + format check for the Python service                                       |
| `npm run load-test -- --users 200 --messages 10`        | Load test the running stack (mock WhatsApp only)                                      |
| `npm run fixtures:reports`                              | Regenerate the Node→Python contract fixtures                                          |
| `npm run db:migrate:dev`                                | Create a new migration from schema changes                                            |
| `npm run db:migrate:deploy`                             | Apply migrations                                                                      |
| `npm run db:seed`                                       | Seed system categories                                                                |

## HTTP endpoints

| Method | Path                 | Description                                                               |
| ------ | -------------------- | ------------------------------------------------------------------------- |
| GET    | `/webhooks/whatsapp` | Meta verification handshake (`hub.verify_token` → echoes `hub.challenge`) |
| POST   | `/webhooks/whatsapp` | Messages + delivery statuses. Requires valid `X-Hub-Signature-256`        |
| GET    | `/health/live`       | Process liveness (no dependencies)                                        |
| GET    | `/health/ready`      | Readiness; `503` if PostgreSQL/Redis unreachable or shutting down         |
| GET    | `/health`            | `{status}` only, for uptime monitors                                      |

The worker exposes the same `/health/*` on `WORKER_HEALTH_PORT` (internal only).

## Production deployment (Azure VM / AWS EC2)

1. **VM**: Ubuntu 24.04, 2 vCPU / 4 GB RAM minimum. Open inbound **80/443 only**
   (plus SSH from your IP).
2. **DNS**: point `MONEYMATE_DOMAIN` (e.g. `api.moneymate.example`) at the VM's
   public IP.
3. **Install Docker**: `curl -fsSL https://get.docker.com | sh`.
4. **Configure**: clone the repo, create `.env` from `.env.example` with
   `NODE_ENV=production`, `WHATSAPP_PROVIDER=meta`, `AI_PROVIDER=openai`, real
   credentials, a strong `POSTGRES_PASSWORD`, an `APP_DATABASE_PASSWORD` for the
   least-privilege runtime role (the API/worker never connect as the owner), a random
   `REPORTING_SERVICE_API_KEY` (`openssl rand -hex 24`), and `MONEYMATE_DOMAIN`.
   `chmod 600 .env`. Production refuses to start with mock providers or any
   `dev-only-…` value.
5. **Start**:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```
   Caddy obtains a Let's Encrypt certificate automatically and only exposes
   `/webhooks/whatsapp*` and `/health*`. PostgreSQL and Redis are not
   published.
6. **Verify**: `curl https://$MONEYMATE_DOMAIN/health`, then from any checkout
   with the production `.env` (database and Redis reachable, e.g. through an SSH
   tunnel) run `npm run preflight -- --public-url https://$MONEYMATE_DOMAIN --ai-call`.
   It is read-only and sends no WhatsApp messages.
7. **Upgrades**: `git pull && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`
   (migrations run automatically in the `migrate` service before the backend
   starts; the backend drains in-flight requests on SIGTERM).
8. **Backups**: `deploy/backup.sh` (nightly via cron; verifies the archive and
   prunes after 14 days). Copy backups off the VM. Restore instructions are in
   the script.
9. **Scale**: `docker compose … up -d --scale worker=3` (per-user ordering and
   scheduler deduplication hold across replicas).

## WhatsApp setup

1. Create a Meta developer app (type _Business_) and add the **WhatsApp** product.
   Meta gives you a free **test number**; add your own phone as a recipient
   under _API Setup_.
2. Note the **Phone number ID** and **WhatsApp Business Account ID**.
3. Create a **System User** in Business Settings, grant it the app + WABA, and
   generate a permanent token with `whatsapp_business_messaging` and
   `whatsapp_business_management` → `WHATSAPP_ACCESS_TOKEN`.
4. App Settings → Basic → **App Secret** → `WHATSAPP_APP_SECRET`.
5. Choose a random `WHATSAPP_VERIFY_TOKEN`.
6. WhatsApp → Configuration → Webhook: callback
   `https://<domain>/webhooks/whatsapp`, verify token as above; subscribe to
   the **messages** field.
7. Submit the message templates: `npm run whatsapp:templates -- --create`
   (definitions in `src/modules/notifications/templates.ts`), then check
   approval with `--status`.

### Live test with a real number (local machine)

```bash
# .env: WHATSAPP_PROVIDER=meta, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
#       WHATSAPP_APP_SECRET (real), WHATSAPP_VERIFY_TOKEN (your random string)
npm run whatsapp:send-test -- --to <your number, digits only> --template hello_world --lang en_US
# -> "Accepted by Meta: wamid...." and the message arrives on your phone

npm run dev & npm run dev:worker &
cloudflared tunnel --url http://localhost:47100    # or: ngrok http 47100
# Meta → WhatsApp → Configuration → Webhook:
#   Callback URL  https://<tunnel-host>/webhooks/whatsapp
#   Verify token  <WHATSAPP_VERIFY_TOKEN>  → "Verify and save", subscribe to "messages"
# Now send "hi" from your phone to the test number.
```

Before going live run `npm run preflight -- --public-url https://<tunnel-host> --ai-call`
(read-only; sends no WhatsApp message). Expected for the chat: the consent prompt with _I agree_ / _Privacy details_ buttons; after
tapping _I agree_, the welcome message. `whatsapp_messages` shows the inbound
row `PROCESSED` and outbound rows moving `ACCEPTED → SENT → DELIVERED → READ`.

## Message understanding (no AI required)

By default (`AI_PROVIDER=rules`) MoneyMate understands messages with a built-in,
deterministic rules engine: no external service, no API key, nothing leaves your
server, ~1 ms per message. It handles single messages and end-of-day lists
(one item per line), relative dates, Indian amounts ("20k", "1.5 lakh",
"₹1,00,000"), common Hinglish, questions, reports, budgets, goals, recurring
payments and corrections. When it is unsure it asks; it never guesses an
amount. Measure it with `npm run eval:ai` (93/93 on the labelled set).

**Optional OpenAI plug-in:** set `AI_PROVIDER=openai`, `OPENAI_API_KEY`,
`OPENAI_MODEL` (structured outputs + tools + image input) and
`OPENAI_TRANSCRIPTION_MODEL` to also accept voice notes and receipt photos. The
model only interprets; every amount must appear in the user's words, dates are
re-resolved deterministically, and all arithmetic stays in the backend. If the
API fails, the rules engine answers instead.

**Receipt photos and UPI screenshots without AI:** with the default
`AI_PROVIDER=rules`, images are read by the reporting service itself
(`POST /ocr/receipt`: PaddleOCR on CPU plus deterministic parsers). Nothing
leaves your server, images are never written to disk, and every scan is shown
back for a Yes/No confirmation before it is recorded. Rebuild the reporting
image after pulling (`docker compose build reporting-service`); the OCR models
are downloaded at build time.

## Reports

`"Generate my December 2026 report"` → period parsed in the user's timezone →
ledger rows queried as a half-open interval → totals computed and reconciled in
Node → Python re-derives every total from the rows and refuses on any
difference → workbook/PDF rendered → reopened and validated (sheets, rows,
formats, charts, formulas) → stored privately (72 h) → uploaded to WhatsApp →
sent with the caption. Status becomes `SENT` only when Meta accepts the
document. Unchanged data reuses the previous file; changed data regenerates.
Workbook sheets: Executive Summary · All Transactions · Category Breakdown ·
Daily Breakdown · Income Analysis · Expense Analysis · Budget Analysis ·
Recurring Transactions (+ hidden `_checks` with live reconciliation formulas).

## Troubleshooting

| Symptom                                              | Fix                                                                                       |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Invalid environment configuration` at startup       | The message lists the variables at fault; compare with `.env.example`.                    |
| `/health/ready` returns 503                          | PostgreSQL unreachable — `docker compose ps postgres`, check `DATABASE_URL`.              |
| `Cannot find module '../generated/prisma/client.js'` | Run `npm run prisma:generate`.                                                            |
| Port 5432/6379 already in use                        | Set `POSTGRES_PORT` / `REDIS_PORT` in `.env`.                                             |
| `migrate` container failed                           | `docker compose logs migrate`; never edit applied migrations.                             |
| Webhook returns 503                                  | `WHATSAPP_APP_SECRET` not set — the webhook fails closed.                                 |
| Webhook returns 401                                  | Signature mismatch: the app secret must be the one of the Meta app that owns the webhook. |
| Meta "Verify and save" fails                         | `WHATSAPP_VERIFY_TOKEN` differs, or the tunnel/HTTPS URL is not reachable.                |
| Messages stored but no replies                       | Worker not running (`docker compose ps worker`) or Redis down (`/health/ready`).          |
| Reply rows `FAILED` with `OUTSIDE_WINDOW` / `131047` | The user hasn't messaged in 24 h; only templates are allowed.                             |

## Security notes

Full review: [docs/SECURITY.md](docs/SECURITY.md).

- Secrets only via environment; `.env` is git-ignored.
- Logs redact amounts, descriptions, phone numbers, tokens and request bodies.
- DB triggers enforce per-user ownership of every reference; audit log is
  append-only.
- Containers run as non-root; DB/Redis bound to localhost in dev and not
  published in production.
