# MoneyMate — Complete Project Guide

> A single, self-contained technical walkthrough of **MoneyMate** — an AI-powered personal finance manager that runs entirely inside WhatsApp. Reading this document from top to bottom explains how every process, module, queue, database table, calculation, security control, report pipeline, and deployment piece fits together.

---

## Table of Contents

1. [What MoneyMate Is & Core Design Principles](#1-what-moneymate-is--core-design-principles)
2. [High-Level Architecture & Processes](#2-high-level-architecture--processes)
3. [Repository & Directory Map](#3-repository--directory-map)
4. [Tech Stack](#4-tech-stack)
5. [End-to-End Message Lifecycle](#5-end-to-end-message-lifecycle)
6. [Conversation Flow, Slash Commands & Interactive Buttons](#6-conversation-flow-slash-commands--interactive-buttons)
7. [Message Understanding (AI Layer) & Guardrails](#7-message-understanding-ai-layer--guardrails)
8. [Financial Ledger, Calculations & Domain Modules](#8-financial-ledger-calculations--domain-modules)
9. [Database Schema & DB-Level Invariants](#9-database-schema--db-level-invariants)
10. [Background Queues, Workers & Scheduler](#10-background-queues-workers--scheduler)
11. [Excel & PDF Report Pipeline (Node ↔ Python)](#11-excel--pdf-report-pipeline-node--python)
12. [Privacy, Retention & Security Model](#12-privacy-retention--security-model)
13. [Environment Configuration Reference](#13-environment-configuration-reference)
14. [HTTP Endpoints & Health Checks](#14-http-endpoints--health-checks)
15. [Local Development, Simulation, Scripts & CI](#15-local-development-simulation-scripts--ci)
16. [Production Deployment & Operations](#16-production-deployment--operations)
17. [Existing Documentation Index](#17-existing-documentation-index)

---

## 1. What MoneyMate Is & Core Design Principles

**MoneyMate** is a WhatsApp-only personal finance manager: there is no mobile app and no web dashboard. Users chat naturally with a WhatsApp Business number to:

- Record expenses, income, refunds, and inter-account transfers (single messages or multi-line end-of-day lists).
- Optionally send voice notes or receipt photos (when OpenAI is enabled).
- Edit, delete, or undo transactions with an append-only audit trail.
- Ask spending questions and get decimal-safe answers and grounded insights.
- Manage monthly budgets (with 50 / 80 / 100% alerts), reminder-first or auto-recorded recurring transactions, and savings goals (with 25 / 50 / 75 / 100% milestones).
- Receive verified 8-sheet Excel workbooks or PDF statements directly as WhatsApp documents.
- Export or permanently delete their data.

### Core Engineering Principles

1. **Deterministic math, never AI math:** Every total, share, cash flow, average, budget status, and comparison is computed in TypeScript using `decimal.js` (`NUMERIC(19,4)` in PostgreSQL). Language models never touch SQL, never write to the database, and never perform arithmetic.
2. **Never invent financial facts:** Every amount extracted from free text must literally appear in the user's message (`isAmountInText`). Dates are re-resolved deterministically from text phrases. Missing amounts trigger clarification questions instead of guesses.
3. **No AI required by default:** Out of the box (`AI_PROVIDER=rules`), a built-in deterministic rules engine handles message understanding locally with zero external API calls. OpenAI (`AI_PROVIDER=openai`) is an optional plug-in for voice transcription, receipt OCR/vision, LLM phrasing, and conversational insights — and falls back to the rules engine on failure.
4. **Thin HTTP layer, async durable processing:** The API process only verifies signatures, persists webhooks (deduplicated), and enqueues BullMQ jobs before returning `200 OK` to Meta. All business logic runs in the worker process.
5. **Idempotency everywhere:** Webhook redeliveries, queued jobs, outbound replies, recurring occurrences, budget alerts, daily/monthly summaries, and receipt scans are all protected by unique database constraints and deterministic BullMQ job IDs.
6. **Fail closed & privacy by default:** Unconfigured webhook secrets return `503`, invalid HMAC signatures return `401`, production refuses to start with mock providers or `dev-only-…` secrets, logs redact sensitive fields, and users must accept the privacy notice before any financial data is stored.
7. **Provider-neutral ports:** Both WhatsApp (`WhatsAppProvider`) and AI (`AiProvider`) are abstracted behind clean interfaces wired in a single composition root (`src/container.ts`) with no global singletons.

---

## 2. High-Level Architecture & Processes

MoneyMate runs as **three application processes** plus **PostgreSQL** and **Redis** (and **Caddy** as TLS reverse proxy in production).

```mermaid
flowchart LR
    User["WhatsApp User"] <--> Meta["Meta WhatsApp Cloud API"]
    Meta -->|"GET verify / POST signed webhook"| Caddy["Caddy (HTTPS, prod only)"]
    Caddy --> API["API Process (src/server.ts)"]
    API -->|"persist & dedupe"| PG["PostgreSQL 17"]
    API -->|"enqueue jobs"| Redis["Redis 7 / BullMQ 5"]
    Redis -->|"consume 5 queues"| Worker["Worker Process (src/worker.ts)"]
    Worker <--> PG
    Worker <-->|"locks & rate limits"| Redis
    Worker -->|"POST /render/xlsx or pdf (X-API-Key)"| Py["Reporting Service (FastAPI / Python 3.12)"]
    Worker -->|"optional: interpret, transcribe, vision, insights"| OpenAI["OpenAI API (optional)"]
    Worker -->|"send messages & upload media"| Meta
    Worker <-->|"0600 files"| Disk["Private Report Storage (72h TTL)"]
```

### Runtime Processes

| Process                | Entrypoint                      | Responsibility                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API**                | `src/server.ts`                 | Express 5 HTTP server (`PORT`, default `9000`). Serves `/webhooks/whatsapp` (verification + HMAC-verified ingestion) and `/health*`. Persists inbound rows and enqueues BullMQ jobs only — no AI, no report rendering.                                                                               |
| **Worker**             | `src/worker.ts`                 | Runs BullMQ workers for all 5 queues (`whatsapp-inbound`, `whatsapp-outbound`, `whatsapp-status`, `reports`, `scheduler`), runs the `InboundRecovery` sweeper every 60 s, and exposes internal `/health*` on `WORKER_HEALTH_PORT` (default `9001`). Can be scaled horizontally (`--scale worker=3`). |
| **Reporting Service**  | `reporting-service/app/main.py` | Internal FastAPI service (port `8000`). Accepts `ReportPayload` JSON with `X-API-Key`, independently reconciles all totals against raw rows, renders Excel (`.xlsx`) via `openpyxl` or PDF via `ReportLab`, re-opens and validates output, and returns base64 + SHA-256 + check results.             |
| **Migrate (one-shot)** | `docker-compose.yml`            | Runs `prisma migrate deploy`, `npm run db:seed`, and `npm run db:app-role` using the owner DB role before `backend` and `worker` start.                                                                                                                                                              |
| **PostgreSQL 17**      | compose                         | Primary system of record (financial ledger, messages, states, reports, audit logs).                                                                                                                                                                                                                  |
| **Redis 7.4**          | compose                         | BullMQ queues (AOF enabled), per-user processing locks, per-user rate limiting, and global outbound send-rate limiting across worker replicas.                                                                                                                                                       |
| **Caddy 2.10**         | `docker-compose.prod.yml`       | Production-only reverse proxy providing automatic Let's Encrypt TLS on ports 80/443. Exposes **only** `/webhooks/whatsapp*`, `/health`, and `/health/live`.                                                                                                                                          |

### Composition Root (`src/container.ts`)

Both `src/server.ts` and `src/worker.ts` (as well as E2E tests) construct dependencies via `createContainer(env, logger, overrides)`. It wires:

- Prisma DB client (`@prisma/adapter-pg`) and Redis (`ioredis`)
- BullMQ queues (`createQueues`)
- `WhatsAppProvider` (`MetaCloudWhatsAppProvider` or `MockWhatsAppProvider`)
- `AiProvider` (`OpenAiProvider`, `RulesAiProvider`, or `MockAiProvider`) + `fallbackAi` (always `RulesAiProvider`)
- Domain services (`users`, `categories`, `accounts`, `transactions`, `guards`, `finance`, `budgets`, `recurring`, `goals`, `insights`, `reports`, `privacy`, `settings`, `notifications`, `state`, `scheduler`)
- Messaging & queue processors (`sender`, `conversation`, `webhook`, `inboundProcessor`, `outboundProcessor`, `statusProcessor`, `recovery`)
- Health checks (`database` critical, `redis` critical, `reporting` non-critical when configured)

---

## 3. Repository & Directory Map

```text
moneymate/
├── src/
│   ├── server.ts                  # API process entry point
│   ├── worker.ts                  # Worker process entry point
│   ├── app.ts                     # Express app factory (pinoHttp, helmet, rawBody capture, health, webhook)
│   ├── container.ts               # Dependency-injection composition root
│   ├── config/
│   │   ├── environment.ts         # Zod-validated env schema (only place reading process.env)
│   │   ├── database.ts            # Prisma client factory & ping
│   │   ├── redis.ts               # ioredis connection factory & ping
│   │   └── whatsapp.ts            # Normalized WhatsApp config helper
│   ├── middleware/
│   │   ├── error-handler.ts       # 404 & error handler (exposes AppError messages safely)
│   │   ├── rate-limiter.ts        # Per-IP rate limiter for /webhooks/whatsapp
│   │   └── webhook-verification.ts# Fail-closed X-Hub-Signature-256 HMAC verification
│   ├── jobs/
│   │   ├── queues.ts              # 5 BullMQ queues, retry/backoff policies, deterministic jobIds
│   │   ├── workers.ts             # Worker registration, global outbound limiter, job schedulers
│   │   ├── recovery.ts            # InboundRecovery sweeper (re-enqueues stale RECEIVED rows)
│   │   └── processors/
│   │       ├── inbound.processor.ts  # Lock, ordering, registration, rate limit, conversation, replies
│   │       ├── outbound.processor.ts # Provider send, ACCEPTED/FAILED tracking, report listener
│   │       └── status.processor.ts   # SENT/DELIVERED/READ/FAILED updates with overtake retry
│   ├── modules/
│   │   ├── accounts/              # Account CRUD, opening balance, default account, type parsing
│   │   ├── ai/                    # AiProvider port, Zod/JSON schemas, rules/openai/mock engines, prompts
│   │   ├── budgets/               # Effective-dated monthly budgets, status, 50/80/100% alert claiming
│   │   ├── categories/            # System + custom categories, keyword-based guessing
│   │   ├── commands/              # Deterministic slash command router (no AI)
│   │   ├── conversation/          # Consent/deletion gates, text/voice/receipt/button routing, formatters, replies, state
│   │   ├── finance/               # Pure calculator.ts + DB-backed FinanceService (ledger, summary, dataVersion, balances)
│   │   ├── goals/                 # Savings goals, explicit contributions, 25/50/75/100% milestones
│   │   ├── health/                # Liveness & readiness service/router
│   │   ├── insights/              # Read-only toolset, numeric grounding check, deterministic fallback
│   │   ├── notifications/         # Idempotent NotificationLog claims, SchedulerService, Meta templates
│   │   ├── privacy/               # JSON export, 7-day deletion grace period, 90-day text retention purge
│   │   ├── recurring/             # Schedule math (daily/weekly/monthly clamping) + RecurringService
│   │   ├── reports/               # ReportService, payload builder, ReportingClient, ReportFileStore
│   │   ├── settings/              # Currency, timezone, name, notification prefs, clock parser
│   │   ├── transactions/          # Ledger writes (transfers, refunds, soft-delete, audit) + TransactionGuards
│   │   ├── users/                 # User registration by wa_id, consent acceptance, lastInboundAt tracking
│   │   └── whatsapp/              # Meta/Mock providers, webhook parser/controller/service, MessageSender, MessageRepository, HMAC
│   ├── shared/
│   │   ├── constants/             # APP_VERSION, system categories, privacy notice version & retention windows
│   │   ├── errors/                # AppError hierarchy (Validation, Conflict, NotFound, Unauthorized, ServiceUnavailable)
│   │   └── utils/                 # decimal.js money helpers, amounts parser, dates/date-phrases, Pino logger, redis-lock, user-rate-limiter, bootstrap
│   └── generated/                 # Git-ignored Prisma 7 ESM client output
├── prisma/
│   ├── schema.prisma              # 14 models + enums
│   ├── seed.ts                    # Idempotent seeding of system expense & income categories
│   ├── app-role.ts                # Creates/updates least-privilege runtime PostgreSQL role
│   └── migrations/                # SQL migrations incl. CHECK constraints, partial unique indexes & triggers
├── reporting-service/             # Python 3.12 FastAPI microservice
│   ├── Dockerfile                 # Multi-stage/runtime image with DejaVu fonts
│   ├── requirements.txt / -dev.txt
│   ├── app/
│   │   ├── main.py                # /health and /render/{xlsx|pdf}
│   │   ├── models.py              # Pydantic v2 ReportPayload v1 schema
│   │   ├── report_calculator.py   # Independent Decimal reconciliation against raw rows
│   │   ├── excel_generator.py     # 8-sheet workbook + hidden _checks sheet + formula-injection guard
│   │   ├── pdf_generator.py       # ReportLab statement with Indian grouping & Vector charts
│   │   ├── validators.py          # Post-render workbook/PDF structural verification
│   │   └── theme.py               # Colors, typography, layout constants
│   └── tests/                     # Pytest suite + Node→Python contract fixtures
├── scripts/                       # Dev, eval, template, smoke-test, load-test & preflight CLI tools
├── deploy/
│   ├── Caddyfile                  # Production TLS proxy with public path allowlist
│   └── backup.sh                  # Nightly pg_dump -Fc with archive verification & 14-day pruning
├── tests/                         # Vitest unit, integration, E2E, eval dataset & helpers
├── docs/                          # Deep-dive docs (PRD, ARCHITECTURE, DATABASE, etc.)
├── Dockerfile                     # Multi-stage Node 24 build & non-root runtime image
├── docker-compose.yml             # Full local stack
├── docker-compose.prod.yml        # Production overlay (Caddy, app DB role, no public DB/Redis)
└── .github/workflows/ci.yml       # Full CI: typecheck, lint, prettier, eval, migrate, pytest, vitest, Docker builds
```

---

## 4. Tech Stack

| Layer                     | Technologies                                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend Runtime**       | Node.js `>= 22.12` (Docker uses `node:24-bookworm-slim`), TypeScript `6.0.3` (strict ESM)                                              |
| **HTTP & Security**       | Express `5.3.0`, Helmet `8.3.1`, `express-rate-limit` `8.7.5`, Zod `4.6.7`, Pino `10.4.0` / `pino-http` `11.0.0`                       |
| **Math & Data**           | `decimal.js` `10.6.0` (precision 34, banker's rounding), PostgreSQL `17-alpine`, Prisma `7.10.1` (`@prisma/adapter-pg`, `pg` `8.23.1`) |
| **Queues & Caching**      | Redis `7.4-alpine`, `ioredis` `5.11.1`, BullMQ `5.81.6`                                                                                |
| **Reporting Service**     | Python `3.12`, FastAPI, Pydantic v2, `openpyxl`, `ReportLab`, `uvicorn`, `fonts-dejavu-core`                                           |
| **External Integrations** | Meta WhatsApp Cloud API (default `v23.0`), OpenAI API (optional: structured outputs, tools, transcription, vision)                     |
| **Testing & Tooling**     | Vitest `4.1.12`, Supertest `7.3.2`, ESLint `9.39.5`, Prettier `3.10.2`, `tsx` `4.21.0`, Pytest                                         |
| **Deployment**            | Docker / Docker Compose, Caddy `2.10-alpine` (Let's Encrypt TLS)                                                                       |

---

## 5. End-to-End Message Lifecycle

Every inbound WhatsApp event flows through the system like this:

```mermaid
sequenceDiagram
    participant U as WhatsApp User
    participant M as Meta Cloud API
    participant A as API (server.ts)
    participant DB as PostgreSQL
    participant Q as Redis / BullMQ
    participant W as Worker (inbound)
    participant O as Worker (outbound)

    U->>M: Sends message / taps button
    M->>A: POST /webhooks/whatsapp (X-Hub-Signature-256)
    A->>A: IP rate limit + rawBody HMAC-SHA256 check
    A->>DB: insertInbound (unique wa_message_id)
    A->>Q: Enqueue whatsapp-inbound (jobId in-<rowId>)
    A-->>M: 200 { received: true }
    Q->>W: Deliver inbound job
    W->>Q: Acquire Redis lock user:<waId> (90s TTL)
    W->>DB: Check hasEarlierPending (arrival ordering)
    W->>DB: claimInbound -> PROCESSING
    W->>DB: findOrRegister user, attachUser, touchLastInbound
    W-->>M: markRead (non-fatal)
    W->>Q: Per-user rate limit check (30/min default)
    W->>W: ConversationService.handle()
    W->>DB: Persist outbound reply (QUEUED) + check 24h window
    W->>Q: Enqueue whatsapp-outbound (jobId out-<rowId>)
    W->>DB: finishInbound -> PROCESSED
    Q->>O: Deliver outbound job (global rate limiter)
    O->>M: Send reply via WhatsAppProvider
    O->>DB: markOutboundAccepted (wamid)
    M->>A: POST status webhook (SENT/DELIVERED/READ/FAILED)
    A->>Q: Enqueue whatsapp-status
```

### Step-by-Step Guarantees

1. **Webhook Verification (`GET /webhooks/whatsapp`):** Checks `hub.mode === 'subscribe'`, validates `hub.challenge` against `/^[A-Za-z0-9_-]{1,128}$/`, and compares `hub.verify_token` using constant-time `safeEqual`. Returns `200` echoing the challenge, or `403`.
2. **Webhook Ingestion (`POST /webhooks/whatsapp`):**
   - `app.ts` captures the exact `rawBody` buffer inside `express.json({ limit: '1mb', verify })`.
   - `createWebhookSignatureMiddleware` fails closed (`503` if `WHATSAPP_APP_SECRET` is unset, `401` on invalid `X-Hub-Signature-256` HMAC-SHA256).
   - `WebhookService.ingest()` parses the payload with `webhook.schema.ts` (filtering by `expectedPhoneNumberId` when set), calls `insertInbound` (unique `wa_message_id` makes redeliveries no-ops), and enqueues `whatsapp-inbound` if newly created or still `RECEIVED`. Status events are enqueued to `whatsapp-status`.
   - Any DB/Redis error bubbles up as `5xx` so Meta retries safely.
3. **Per-User Locking & Arrival Ordering (`InboundProcessor`):**
   - Acquires Redis lock `user:<peerWaId>` (`90_000 ms` TTL). If busy, delays the job `250 ms` using `DelayedError`.
   - Checks `hasEarlierPending` (with `120_000 ms` stale cutoff) so messages from the same sender are processed in order. If an earlier message is still pending, delays `150 ms`.
   - Atomically claims the row (`RECEIVED -> PROCESSING`).
4. **Registration, Blocking & Rate Limiting:**
   - Registers the user on first message (`findOrRegister` by `wa_id`) and attaches `userId` to the inbound message row.
   - Updates `lastInboundAt` (drives the WhatsApp 24-hour customer-service window).
   - Ignores `BLOCKED` users and `REACTION` messages.
   - Enforces `USER_RATE_LIMIT_PER_MINUTE` (default `30`) via `UserRateLimiter` (sends one "slow down" reply on `deny_notify`).
5. **Idempotent Replies (`MessageSender`):**
   - Replies are keyed by `(inboundId, seq)` inside `metadata` so retried inbound jobs never send duplicate replies.
   - Checks the 24-hour service window before queuing non-template messages; outside the window, either falls back to an approved template (for scheduler notifications) or marks the outbound row `FAILED` with `OUTSIDE_WINDOW`.
6. **Outbound Sending & Status Tracking:**
   - `OutboundProcessor` sends only `QUEUED` rows, records `ACCEPTED` only once the API returns a `wamid`, and immediately fails non-retryable `WhatsAppApiError`s via `UnrecoverableError`.
   - `StatusProcessor` applies `SENT → DELIVERED → READ | FAILED`. If a status webhook arrives before the send call stores the `wamid`, it throws `StatusNotFoundYetError` so BullMQ retries before ignoring unknown IDs. Both processors notify `ReportService.onOutbound()` to update report delivery status.
7. **Safety Net (`InboundRecovery`):**
   - Runs every 60 s in the worker. Finds `RECEIVED` rows older than 60 s and re-enqueues them (or retries failed jobs), leaving active/delayed/waiting jobs untouched.

---

## 6. Conversation Flow, Slash Commands & Interactive Buttons

`ConversationService` (`src/modules/conversation/conversation.service.ts`) processes every message through strict gates in order:

1. **Consent Gate:** If `user.consentVersion !== PRIVACY_NOTICE_VERSION` (`2026-12-v1`), no message is interpreted or stored as financial data. The user receives the consent prompt with _I agree_ (`consent:accept`) and _Privacy details_ (`consent:privacy`) buttons.
2. **Deletion-Pending Gate:** If `user.status === 'DELETION_REQUESTED'`, new financial entries are blocked. Only `/canceldelete` (or button `del:cancel`) and `/export` are allowed during the 7-day grace period.
3. **Message Type Dispatch:**
   - `INTERACTIVE` → Button handler
   - `TEXT` → Command router (if starts with `/`), greeting shortcut (`hi`, `hello`, `namaste`, `start`, `menu`, `help`, etc.), pending confirmation `YES`/`NO` (≤ 3 words), or AI interpretation with optional pending clarification context
   - `AUDIO` → Voice note transcription (only when `ai.supportsVoice` is true; stores transcript on `whatsapp_messages.text_content`, then runs `handleText(..., 'VOICE')`)
   - `IMAGE` → Receipt scanning (only when `ai.supportsReceipts` is true; checks duplicate `mediaSha256` against previously recorded `RECEIPT` transactions, extracts fields, always asks for confirmation button before recording)
   - `DOCUMENT` → Explains documents aren't parsed yet (send a bill as a photo)
   - `REACTION` / `UNSUPPORTED` → Ignored / polite fallback

### Slash Commands (`src/modules/commands/command.router.ts`)

Slash commands bypass the AI layer completely:

| Category                  | Commands                                                                                                                                                     | Purpose                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **General**               | `/help`, `/start`, `/menu`, `/privacy`                                                                                                                       | Help guide and privacy details                                             |
| **Summaries & Ledger**    | `/balance`, `/today`, `/week`, `/month`, `/income [period]`, `/expenses [period]`, `/categories [period]`, `/history [n]` (1–30), `/undo`                    | Instant decimal-safe reads and undo last transaction                       |
| **Budgets**               | `/budget`, `/budgets`, `/removebudget <category\|overall>`                                                                                                   | View or remove effective-dated monthly budgets                             |
| **Goals**                 | `/goals`                                                                                                                                                     | List savings goals and progress                                            |
| **Recurring**             | `/recurring`, `/subscriptions`, `/pause <id\|name>`, `/resume <id\|name>`, `/stop <id\|name>`                                                                | Manage recurring schedules                                                 |
| **Reports**               | `/report [period]`, `/pdf [period]`, `/reports`, `/resend <n>`                                                                                               | Queue Excel/PDF reports, view history, regenerate/resend                   |
| **Accounts & Categories** | `/accounts`, `/addaccount <type> <name> [balance]`, `/addcategory <name> [income\|expense]`                                                                  | Track accounts (cash, bank, savings, credit, wallet) and custom categories |
| **Settings**              | `/settings`, `/currency <code>`, `/timezone <iana>`, `/name <name>`, `/daily <HH:mm\|9pm\|off>`, `/monthly on\|off`, `/alerts on\|off`, `/reminders on\|off` | Preferences and notification toggles                                       |
| **Privacy**               | `/export`, `/delete`, `/canceldelete`                                                                                                                        | Export JSON (+ Excel if transactions exist), schedule/cancel deletion      |

### Interactive Button Protocol

| Button ID Pattern                                     | Action                                                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `consent:accept` / `consent:privacy`                  | Accept privacy notice / show privacy details                                                                   |
| `cs:<stateId>:yes` / `cs:<stateId>:no`                | Confirm or cancel pending `ConversationState` (`create_tx`, `delete_tx`, `create_recurring`, `delete_account`) |
| `tx:undo:<sourceMessageId>`                           | Soft-delete all transactions created by a specific inbound message (batch-safe)                                |
| `rec:yes:<recurringId>:<YYYY-MM-DD>` / `rec:skip:...` | Record or skip a `REMIND`-mode recurring occurrence                                                            |
| `del:cancel`                                          | Cancel scheduled account deletion                                                                              |

---

## 7. Message Understanding (AI Layer) & Guardrails

### Providers (`src/modules/ai/`)

| `AI_PROVIDER`         | Class             | Capabilities                                                   | Notes                                                                                                                                                                                                                                                   |
| --------------------- | ----------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules` _(default)_   | `RulesAiProvider` | Text interpretation only (~1 ms, no network)                   | Deterministic engine covering single & multi-line lists, relative dates, Indian amounts (`20k`, `1.5 lakh`, `₹1,00,000`), common Hinglish, questions, budgets, goals, recurring, corrections. 93/93 baseline on `tests/eval/interpretation-cases.json`. |
| `openai` _(optional)_ | `OpenAiProvider`  | Text, voice transcription, receipt vision, tool-based insights | Uses OpenAI structured outputs (strict JSON Schema). On `AiError`, `ConversationService` falls back automatically to `RulesAiProvider` and notifies the user that degraded mode was used for recorded transactions.                                     |
| `mock` _(tests only)_ | `MockAiProvider`  | Rules + media fixtures                                         | Refused at startup when `NODE_ENV=production`.                                                                                                                                                                                                          |

### Structured Interpretation Contract (`ai.contract.ts`)

Every interpretation output must pass strict Zod validation (`aiInterpretationSchema`) before reaching business logic. The 17 supported intents are:

`CREATE_TRANSACTION`, `UPDATE_TRANSACTION`, `DELETE_TRANSACTION`, `GET_BALANCE`, `GET_SUMMARY`, `GET_TRANSACTIONS`, `GET_REPORT`, `SET_BUDGET`, `GET_BUDGET`, `CREATE_SAVINGS_GOAL`, `ADD_GOAL_CONTRIBUTION`, `GET_GOALS`, `CREATE_RECURRING`, `GET_RECURRING_TRANSACTIONS`, `GET_FINANCIAL_INSIGHTS`, `HELP`, `UNKNOWN`.

Recent conversation turns (up to 6 text messages from the last 30 minutes) plus any active `clarify` state are passed as context.

### Transaction Guardrails (`src/modules/transactions/transaction-guards.ts`)

Before any interpreted transaction can be saved, `TransactionGuards.plan()` enforces:

- **Amount provenance:** Amount must be `> 0`, `<= 1,000,000,000`, and verified to actually exist in the user's words (`isAmountInText`). Otherwise returns a clarification prompt.
- **Type required:** Must be `INCOME`, `EXPENSE`, `REFUND`, or `TRANSFER`; otherwise asks whether it was spent or received.
- **Deterministic date resolution:** Phrases in `date_text` are resolved by `findDateInText()` in the user's timezone, overriding any date guessed by the model.
- **Category resolution:** Matches user's custom or system categories, falls back to keyword matching (`guessCategory`), and finally to `Other` (noting `category_other`).
- **Confirmation triggers** (creates a `ConversationState` with Yes/No buttons instead of saving immediately):
  - `person` — counterparty is a person on `INCOME`/`EXPENSE`
  - `low_confidence` — `confidence < 0.7`
  - `large_amount` — amount `> 1,000,000`
  - `future_date` — date after `today`
  - `old_date` — date older than 366 days
  - `possible_duplicate` — `nearDuplicates()` finds a matching existing transaction
  - `voice` — came from a voice note transcript
  - `model_requested` — model set `requires_confirmation: true`
  - `transfer_untracked` — destination account not tracked

### Grounded Financial Insights (`src/modules/insights/insights.service.ts`)

For open-ended questions like _"Where am I spending most?"_:

- The model only gets access to **6 read-only, user-scoped tools**: `get_period_summary`, `get_category_breakdown`, `get_monthly_trend`, `compare_periods`, `get_top_expenses`, `get_unusual_expenses`.
- Every number in the LLM's answer is checked by `unsupportedNumbers()` against the raw tool outputs (allowing rounded variants, small counts `≤ 12`, dates, and nearby years).
- If any number is unsupported, or no tool was called, or OpenAI is unavailable, MoneyMate automatically replies with `InsightsService.deterministic()` (rule-based trend, top category, biggest increase, unusual expense, savings rate, and budget tip).

---

## 8. Financial Ledger, Calculations & Domain Modules

### Money & Date Rules

- **Storage:** `NUMERIC(19,4)` in PostgreSQL. Amounts are always **positive**; direction comes from `type` and `transferDirection`.
- **Arithmetic:** `decimal.js` configured with `precision: 34` and `ROUND_HALF_EVEN` (banker's rounding) in `src/shared/utils/money.ts`.
- **Formatting:** Indian digit grouping via `Intl.NumberFormat('en-IN')` (e.g., `₹1,00,000`, `₹1,250.50`; whole numbers omit decimals).
- **Dates:** User-meaningful calendar dates (`transaction_date`, budget `effective_from`, report range) are stored as `DATE` in the user's IANA timezone (default `Asia/Kolkata`). Event timestamps are `TIMESTAMPTZ`.

### Summary Formulas (`src/modules/finance/calculator.ts`)

All chat summaries, insights, Excel workbooks, and PDF statements share the same pure `summarize()` and `reconcile()` functions:

- **Currency isolation:** Rows whose `currency` differs from the user's active currency are placed in `foreignCurrencyRows` — never converted, never totalled.
- **Income:** `Σ INCOME`
- **Gross Expenses:** `Σ EXPENSE`
- **Refunds:** `Σ REFUND`
- **Net Expenses:** `Gross Expenses − Refunds`
- **Transfers:** Excluded from income and expense totals. `transfersOut` sums `OUT` legs; `transfersIn` sums `IN` legs.
- **Net Cash Flow:** `Income + Refunds − Gross Expenses`
- **Savings:** `max(Net Cash Flow, 0)` (distinct from Savings Goals!)
- **Savings Rate:** `Net Cash Flow ÷ Income` (`null` if income is zero)
- **Transaction Count:** All non-deleted rows in range counting each transfer **once** (excluding the `IN` leg).
- **Average Daily Expense:** `Net Expenses ÷ days` (elapsed days so far if the period is still open).
- **Highest Expense:** Largest `EXPENSE` row (ties broken by earliest date, then `createdAt`).
- **Unusual Expenses:** `≥ 3×` category median (minimum 4 samples) **or** `≥ 2×` overall p90 (minimum 10 expenses) over the 6-month lookback window.
- **Reconciliation (`reconcile()`):** Independently recomputes totals, category sums, income sums, daily sums, counts, range bounds, and user ownership, returning any discrepancy.

### Domain Modules Summary

- **Accounts (`accounts/`):** `CASH`, `BANK`, `SAVINGS`, `CREDIT_CARD`, `WALLET`, `OTHER`. A reliable balance is only reported when **both** `openingBalance` and `openingBalanceDate` are set (enforced by a DB CHECK constraint). At most one default account per user.
- **Categories (`categories/`):**
  - 13 seeded system expense categories: `Food`, `Transportation`, `Shopping`, `Entertainment`, `Education`, `Healthcare`, `Bills`, `Rent`, `Travel`, `Subscriptions`, `Personal Care`, `Groceries`, `Other`.
  - 6 seeded system income categories: `Salary`, `Freelancing`, `Business`, `Investments`, `Gifts`, `Other`.
  - Users can add custom categories on top of system categories.
- **Transactions (`transactions/`):** Supports `INCOME`, `EXPENSE`, `REFUND` (optional `refundOfId`), and `TRANSFER` (two linked rows sharing `transferGroupId` with `OUT`/`IN`). Soft-deleted via `deletedAt` so undo works and audit history stays intact. Every create/update/delete writes an `audit_logs` record.
- **Budgets (`budgets/`):** `MONTHLY`, either overall (`categoryId = NULL`) or per expense category. **Effective-dated** (`effectiveFrom` inclusive, `effectiveTo` exclusive): changing a budget closes the prior row at the start of the current month so historical reports stay accurate. Alert thresholds: **50%, 80%, 100%** (each `(budget, month, threshold)` claimed once in `notification_logs`). Statuses: `On track` (`< 80%`), `Near limit` (`80%–100%`), `Exceeded` (`> 100%`).
- **Recurring Transactions (`recurring/`):** Schedules only — not counted as spending until recorded. Supports `DAILY`, `WEEKLY` (`anchorDay` 0–6), and `MONTHLY` (`anchorDay` 1–31, clamped to month end) with `interval >= 1`. Two modes:
  - `REMIND` _(default)_: asks the user with `Yes, record it` / `Skip` buttons.
  - `AUTO`: records directly with `actor = 'SCHEDULER'` and notifies the user with an undo hint.
  - Optional `remindDaysBefore` upcoming reminder.
- **Savings Goals (`goals/`):** Tracked separately from account balances via explicit `SavingsGoalContribution` rows (positive deposit, negative withdrawal). `currentAmount` is updated in the same DB transaction as each contribution. Milestones notified once each at **25%, 50%, 75%, 100%** (reaching 100% marks the goal `ACHIEVED`).

---

## 9. Database Schema & DB-Level Invariants

Defined in `prisma/schema.prisma` (14 models) and hardened in `prisma/migrations/`.

### Models Overview

| Table                        | Purpose                                                                                                  | Key Constraints / Notes                                                                                                                                                                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `users`                      | Account identity (`wa_id`, E.164 `phone_number`), currency, timezone, status, consent, `last_inbound_at` | `currency ~ '^[A-Z]{3}$'`, `phone_number` E.164 check                                                                                                                                                                                            |
| `accounts`                   | User financial accounts                                                                                  | Unique `(user_id, name)`; `opening_balance` & `opening_balance_date` must both be NULL or both set; partial unique index: one default per user                                                                                                   |
| `categories`                 | System (`user_id IS NULL`) & custom categories                                                           | `is_system = (user_id IS NULL)`; case-insensitive unique custom name per `(user_id, kind)`; unique system name per `(kind, name)`                                                                                                                |
| `transactions`               | Core financial ledger                                                                                    | `amount > 0`; transfer shape check (`transfer_group_id` & `transfer_direction` required iff `TRANSFER`); unique `(source_message_id, source_index)` & `(recurring_id, recurrence_date)`; unique transfer leg index; soft delete via `deleted_at` |
| `budgets`                    | Effective-dated monthly budgets                                                                          | `amount > 0`; `effective_to > effective_from`; partial unique index: one open budget per `(user, category, period)`                                                                                                                              |
| `recurring_transactions`     | Payment/income schedules                                                                                 | `type IN ('INCOME', 'EXPENSE')`; `amount > 0`; `interval >= 1`; `anchor_day` validated for `WEEKLY`/`MONTHLY`                                                                                                                                    |
| `savings_goals`              | Goal targets & denormalized running total                                                                | Unique `(user_id, name)`; `target_amount > 0`; `last_milestone_pct` 0–100                                                                                                                                                                        |
| `savings_goal_contributions` | Deposits/withdrawals toward a goal                                                                       | `amount <> 0`                                                                                                                                                                                                                                    |
| `notification_preferences`   | Per-user notification toggles & `daily_summary_time`                                                     | `daily_summary_time` format `HH:mm`                                                                                                                                                                                                              |
| `notification_logs`          | Idempotency ledger for every notification                                                                | Unique `dedupe_key` (e.g. `budget:<id>:2026-12:80`, `daily:<userId>:2026-12-26`)                                                                                                                                                                 |
| `whatsapp_messages`          | All inbound & outbound messages + delivery statuses                                                      | Unique `wa_message_id`; `peer_wa_id` digits check (`^[1-9][0-9]{6,14}$`); indexes for ordering, retention & receipt `media_sha256` dedupe                                                                                                        |
| `conversation_states`        | One active pending confirmation/clarification per user                                                   | Versioned JSON `payload`, `expires_at`                                                                                                                                                                                                           |
| `audit_logs`                 | Append-only history of financial & privacy mutations                                                     | `BEFORE UPDATE` trigger prevents updates; runtime DB role has `UPDATE`/`DELETE`/`TRUNCATE` revoked                                                                                                                                               |
| `generated_reports`          | Report metadata, `data_version` fingerprint, storage key, delivery status                                | `end_date >= start_date`; indexed by `(user_id, type, start_date, end_date)` & `expires_at`                                                                                                                                                      |

### Cross-User Ownership Triggers

Migration SQL defines PostgreSQL triggers enforcing that every reference belongs to the same user (never trusting application code alone):

- `transactions_integrity`
- `budgets_owned_refs`
- `recurring_owned_refs`
- `goal_contributions_owned_refs`
- `audit_logs_no_update`

### Least-Privilege Runtime Role (`prisma/app-role.ts`)

When `APP_DATABASE_USER` and `APP_DATABASE_PASSWORD` are set (mandatory in production via `docker-compose.prod.yml`), the `migrate` container configures a login role with:

- `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`
- `SELECT, INSERT, UPDATE, DELETE` on data tables (plus default privileges for future migrations)
- **No** `CREATE` on schema `public` (cannot run DDL)
- **No** `UPDATE, DELETE, TRUNCATE` on `audit_logs` (user deletion cascade still works when deleting `users`)
- **No** access to `_prisma_migrations`

---

## 10. Background Queues, Workers & Scheduler

### BullMQ Queues (`src/jobs/queues.ts` & `src/jobs/workers.ts`)

| Queue               | Attempts | Backoff                     | Worker Concurrency        | Special Settings                                                                                                     |
| ------------------- | -------- | --------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `whatsapp-inbound`  | 3        | exponential, 1s, jitter 0.5 | `WORKER_CONCURRENCY` (10) | Deterministic `jobId`: `in-<messageId>`. Final failure marks row `FAILED` & notifies user.                           |
| `whatsapp-outbound` | 5        | exponential, 1s, jitter 0.5 | `WORKER_CONCURRENCY` (10) | Global Redis rate limiter: `WHATSAPP_MAX_SENDS_PER_SECOND` / 1000 ms. `jobId`: `out-<messageId>`.                    |
| `whatsapp-status`   | 6        | exponential, 2s, jitter 0.5 | `WORKER_CONCURRENCY` (10) | `jobId`: `st-<base64url(waMessageId)>-<status>`. Retries `StatusNotFoundYetError` if status overtakes send response. |
| `reports`           | 3        | exponential, 5s, jitter 0.3 | 2                         | `lockDuration: 180_000 ms`. `jobId`: `rep-<reportId>`.                                                               |
| `scheduler`         | 1        | none                        | 1                         | `lockDuration: 300_000 ms`. Upserted idempotently across worker replicas.                                            |

Completed jobs are retained briefly (`age: 3600`, `count: 5000`); failed jobs are kept 7 days for inspection (job data never contains secrets).

### Scheduler Jobs (`src/modules/notifications/scheduler.service.ts`)

Only runs when `ENABLE_SCHEDULER=true` (in the worker process):

1. **`tick` (every 60 seconds):**
   - `recurring`: Finds active due schedules (scanning up to UTC+14 `Pacific/Kiritimati` so no timezone is missed), atomically advances `nextRunDate` via compare-and-set, then records (`AUTO`) or asks confirmation (`REMIND`).
   - `upcoming`: Sends upcoming reminders `remindDaysBefore` ahead of `nextRunDate`.
   - `daily`: Sends daily summary once user's local time passes `dailySummaryTime` (if enabled).
   - `monthly`: On the 1st of the month at/after `09:00` local time, sends previous month summary with top categories, budgets, and comparison (if enabled and non-empty).
2. **`daily-maintenance` (hourly at minute `:15`):**
   - `budgetSweep`: Safety net catching budget thresholds crossed via edits rather than new expenses.
   - `reportFilesExpired`: Deletes expired report files from disk and marks undelivered rows `EXPIRED`.
   - `messageTextPurged`: Nulls out `whatsapp_messages.text_content` older than 90 days and deletes expired `conversation_states`.
   - `accountsDeleted`: Permanently erases users whose 7-day deletion grace period has passed (deletes report files first, then messages by `peerWaId` and the `users` row).

Every scheduled message claims a unique `dedupe_key` in `notification_logs` before sending, so overlapping or retried ticks never send duplicates.

### WhatsApp 24-Hour Window & Utility Templates (`src/modules/notifications/templates.ts`)

Outside the 24-hour customer-service window, Meta only allows pre-approved templates. `TEMPLATE_DEFINITIONS` is the single source of truth for both sending (`buildTemplate()`, which validates placeholder & button counts and strips newlines/tabs/4+ spaces) and Meta submission (`npm run whatsapp:templates -- --create`):

- `daily_summary`
- `monthly_summary`
- `budget_alert`
- `recurring_confirm` (quick replies: _Yes, record it_, _Skip_)
- `recurring_upcoming`
- `recurring_recorded`

---

## 11. Excel & PDF Report Pipeline (Node ↔ Python)

```mermaid
stateDiagram-v2
    [*] --> PENDING: ReportService.request()
    PENDING --> GENERATING: Worker starts
    GENERATING --> GENERATED: Reuse unchanged file OR Python render + validate + store
    GENERATED --> UPLOADED: uploadMedia() to WhatsApp
    UPLOADED --> SENT: Outbound accepted (wamid)
    SENT --> DELIVERED: Status webhook DELIVERED/READ
    PENDING --> FAILED: Exhausted retries
    GENERATING --> FAILED: Render/reconcile failure
    UPLOADED --> FAILED: 24h window closed / delivery failed
    PENDING --> EXPIRED: Retention elapsed before delivery
    GENERATED --> EXPIRED: Retention elapsed before delivery
```

### Flow Details

1. **Fingerprint & Reuse:** Computes `finance.dataVersion(userId, start, end)`. If a non-expired report with the exact same type, scope, format, date range, filters, and `dataVersion` already exists on disk, the existing file is reused without calling Python.
2. **Payload & Node Reconciliation:** `buildReportPayload()` collects ledger rows, owned IDs (for isolation verification), previous period comparison, budgets by month, recurring schedules, and opening/closing balances (for `FULL` reports only). Reports support `DAILY`, `WEEKLY`, `MONTHLY`, `QUARTERLY`, `YEARLY`, and `CUSTOM` (up to `366 * 3` days) with scopes `FULL`, `CATEGORY`, `INCOME_ONLY`, `EXPENSE_ONLY`.
3. **Python Reporting Service (`reporting-service/app/main.py`):**
   - `POST /render/{xlsx|pdf}` authenticated via constant-time `X-API-Key` comparison (must be ≥ 24 chars).
   - Request body capped at `25 MB` (`413`).
   - Validates JSON against Pydantic v2 `ReportPayload` (`422` returns field paths only — never financial values).
   - Runs independent `report_calculator.reconcile(payload)` in Python `Decimal`; refuses with `422` on **any** discrepancy.
   - Renders file and runs post-render structural checks (`validate_xlsx` / `validate_pdf`).
   - Returns `{ file_base64, sha256, size, generator_version, checks }`.
   - Swagger/OpenAPI docs are disabled (`docs_url=None, redoc_url=None, openapi_url=None`).
4. **8-Sheet Excel Workbook (`excel_generator.py`):**
   1. `Executive Summary`
   2. `All Transactions`
   3. `Category Breakdown`
   4. `Daily Breakdown`
   5. `Income Analysis`
   6. `Expense Analysis`
   7. `Budget Analysis`
   8. `Recurring Transactions`
   - Plus hidden `_checks` sheet with live Excel reconciliation formulas.
   - **Spreadsheet formula-injection guard:** `safe_text()` prefixes any user text starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `’` so Excel treats it strictly as data.
5. **PDF Statement (`pdf_generator.py`):** Styled ReportLab document with DejaVu fonts, Indian digit grouping, and vector bar/pie/trend charts.
6. **Private Storage (`ReportFileStore`):** Stored on disk under random keys (`<userId>/<32-hex>.<ext>`) with `0700` per-user directories and `0600` file permissions, strict regex + path-traversal checks, never served over HTTP. Leaves the server only via WhatsApp media upload. Expired after `REPORT_RETENTION_HOURS` (default `72`).

---

## 12. Privacy, Retention & Security Model

### Privacy & Retention (`src/shared/constants/privacy.ts` & `src/modules/privacy/privacy.service.ts`)

- **Consent version:** `2026-12-v1` (bumping requires users to re-consent).
- **Message text retention:** `90 days` (`textContent` nulled by maintenance job).
- **Report file retention:** `72 hours` (configurable via `REPORT_RETENTION_HOURS`).
- **Account deletion grace period:** `7 days` (`/delete` → `DELETION_REQUESTED`, cancelable via `/canceldelete`). After 7 days, report files, messages keyed by `peerWaId`, and the `users` row (cascading to all owned tables including `audit_logs`) are permanently erased.
- **Data export (`/export`):** Uploads a complete JSON export (`moneymate-export-v1`) covering profile, preferences, accounts, categories, transactions, budgets, recurring, goals, contributions, reports metadata, and audit logs — plus queues a full-history Excel workbook if reporting is configured and transactions exist. Records an `EXPORT` entry in `audit_logs`.

### Security Controls

- **Webhook authentication:** `X-Hub-Signature-256` HMAC-SHA256 over `rawBody` with `timingSafeEqual`; fails closed (`503`) if `WHATSAPP_APP_SECRET` is missing. Verify token compared with `safeEqual`.
- **Rate limiting:** Per-IP limit on `/webhooks/whatsapp` (`WEBHOOK_RATE_LIMIT_PER_MINUTE`, default `1200`) + per-user Redis limit (`USER_RATE_LIMIT_PER_MINUTE`, default `30`).
- **HTTP hardening:** `x-powered-by` disabled, Helmet CSP `default-src 'none'`, `1mb` JSON limit, `X-Request-Id` sanitized (`^[A-Za-z0-9-]{8,64}$`).
- **Log redaction (`src/shared/utils/logger.ts`):** Pino redacts auth/cookie/signature/API-key headers, `req.body`, tokens/secrets/passwords, phone numbers, `waId`, `from`, message bodies, amounts, descriptions, merchants, transcripts, transactions, and balances. Prisma errors withhold their raw message (which can embed query arguments) and log only `code`/`model`/`target`.
- **Production startup guards (`environment.ts`):** Startup aborts (naming offending keys, never values) if `NODE_ENV=production` and:
  - `WHATSAPP_PROVIDER=mock` or `AI_PROVIDER=mock`
  - Missing WhatsApp/OpenAI/Reporting credentials required for the active provider
  - Any `dev-only…` value left in `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, or `REPORTING_SERVICE_API_KEY`
  - `WHATSAPP_APP_SECRET < 16 chars` or `REPORTING_SERVICE_API_KEY < 24 chars`
- **Container & network isolation:** Non-root `node` user in runtime image; Prisma CLI (`mysql2`/`effect`) stripped from runtime image; PostgreSQL, Redis, and reporting service ports are bound to `127.0.0.1` in dev and **not published at all** in production; Caddy allows only `/webhooks/whatsapp*`, `/health`, and `/health/live`.

---

## 13. Environment Configuration Reference

All backend variables are declared and validated in `src/config/environment.ts` (nothing else reads `process.env`).

| Variable                         | Default                      | Required in Prod    | Description                                          |
| -------------------------------- | ---------------------------- | ------------------- | ---------------------------------------------------- |
| `NODE_ENV`                       | `development`                | `production`        | Runtime mode (`development` / `test` / `production`) |
| `PORT`                           | `9000`                       | no                  | API HTTP listen port                                 |
| `LOG_LEVEL`                      | `info`                       | no                  | Pino log level                                       |
| `TRUST_PROXY_HOPS`               | `0` (`1` in prod compose)    | no                  | Reverse proxy hops for `req.ip`                      |
| `SHUTDOWN_TIMEOUT_MS`            | `15000`                      | no                  | Graceful drain deadline                              |
| `DATABASE_URL`                   | _(required)_                 | yes                 | `postgresql://` connection string (app role in prod) |
| `DATABASE_POOL_MAX`              | `10`                         | no                  | Pool size (`1–100`)                                  |
| `APP_DATABASE_USER` / `PASSWORD` | —                            | yes (prod compose)  | Least-privilege runtime PostgreSQL role              |
| `REDIS_URL`                      | `redis://localhost:6379`     | yes                 | `redis://` or `rediss://` URL                        |
| `QUEUE_PREFIX`                   | `moneymate`                  | no                  | BullMQ & Redis key prefix                            |
| `WORKER_CONCURRENCY`             | `10`                         | no                  | Concurrency for inbound/outbound/status workers      |
| `WORKER_HEALTH_PORT`             | `9001`                       | no                  | Internal worker health server port                   |
| `USER_RATE_LIMIT_PER_MINUTE`     | `30`                         | no                  | Per-sender inbound rate limit                        |
| `WEBHOOK_RATE_LIMIT_PER_MINUTE`  | `1200`                       | no                  | Per-IP webhook endpoint limit                        |
| `WHATSAPP_PROVIDER`              | `mock`                       | must be `meta`      | `meta` or `mock`                                     |
| `WHATSAPP_ACCESS_TOKEN`          | —                            | when `meta`         | Permanent System User token                          |
| `WHATSAPP_PHONE_NUMBER_ID`       | —                            | when `meta`         | Sending phone number ID                              |
| `WHATSAPP_BUSINESS_ACCOUNT_ID`   | —                            | for templates       | WABA ID (used by `whatsapp:templates`)               |
| `WHATSAPP_VERIFY_TOKEN`          | —                            | when `meta`         | Webhook verification token (no `dev-only`)           |
| `WHATSAPP_APP_SECRET`            | —                            | when `meta`         | Meta App Secret ≥ 16 chars (no `dev-only`)           |
| `WHATSAPP_API_VERSION`           | `v23.0`                      | no                  | Graph API version                                    |
| `WHATSAPP_GRAPH_BASE_URL`        | `https://graph.facebook.com` | no                  | Graph API base URL                                   |
| `WHATSAPP_MAX_SENDS_PER_SECOND`  | `20`                         | no                  | Global outbound send cap                             |
| `WHATSAPP_HTTP_TIMEOUT_MS`       | `15000`                      | no                  | Meta HTTP timeout                                    |
| `WHATSAPP_MOCK_OUTBOX_FILE`      | —                            | mock only           | JSONL file capturing mock outbound replies           |
| `AI_PROVIDER`                    | `rules`                      | `rules` or `openai` | `rules`, `openai`, or `mock` (tests only)            |
| `OPENAI_API_KEY`                 | —                            | when `openai`       | OpenAI API key                                       |
| `OPENAI_MODEL`                   | —                            | when `openai`       | Model supporting structured outputs, tools & vision  |
| `OPENAI_TRANSCRIPTION_MODEL`     | —                            | optional            | Audio transcription model for voice notes            |
| `OPENAI_BASE_URL`                | `https://api.openai.com/v1`  | no                  | OpenAI API base URL                                  |
| `OPENAI_TIMEOUT_MS`              | `20000`                      | no                  | OpenAI HTTP timeout                                  |
| `MAX_MEDIA_BYTES`                | `16777216` (16 MB)           | no                  | Max downloaded voice note / receipt image            |
| `APP_TIMEZONE`                   | `Asia/Kolkata`               | no                  | Default IANA timezone for new users                  |
| `DEFAULT_CURRENCY`               | `INR`                        | no                  | Default ISO 4217 currency for new users              |
| `REPORTING_SERVICE_URL`          | —                            | yes                 | Internal URL of Python reporting service             |
| `REPORTING_SERVICE_API_KEY`      | —                            | yes (≥ 24 chars)    | Shared secret header `X-API-Key` (no `dev-only`)     |
| `REPORT_STORAGE_DIR`             | `./storage/reports`          | no                  | Private on-disk report store path                    |
| `REPORT_RETENTION_HOURS`         | `72`                         | no                  | Hours before report files are deleted                |
| `REPORTING_TIMEOUT_MS`           | `120000`                     | no                  | Node→Python render timeout                           |
| `ENABLE_SCHEDULER`               | `false` (`true` in compose)  | no                  | Enables BullMQ scheduler worker                      |
| `MONEYMATE_DOMAIN`               | —                            | yes (prod compose)  | Public domain served by Caddy                        |

---

## 14. HTTP Endpoints & Health Checks

| Service             | Method & Path              | Access                      | Purpose                                                           |
| ------------------- | -------------------------- | --------------------------- | ----------------------------------------------------------------- |
| API (`:9000`)       | `GET /webhooks/whatsapp`   | Public                      | Meta webhook subscription verification handshake                  |
| API (`:9000`)       | `POST /webhooks/whatsapp`  | Public (HMAC-signed)        | Inbound messages & delivery statuses                              |
| API (`:9000`)       | `GET /health/live`         | Public                      | Liveness probe (no dependency checks)                             |
| API (`:9000`)       | `GET /health/ready`        | Internal (blocked by Caddy) | Readiness probe (`503` if PostgreSQL/Redis down or shutting down) |
| API (`:9000`)       | `GET /health`              | Public                      | Minimal `{ status }` for uptime monitors                          |
| Worker (`:9001`)    | `GET /health*`             | Internal only               | Same health router for worker container healthcheck               |
| Reporting (`:8000`) | `GET /health`              | Internal only               | Returns `{ status: "ok", version }`                               |
| Reporting (`:8000`) | `POST /render/{xlsx\|pdf}` | Internal (`X-API-Key`)      | Reconciles, renders, validates & returns report artifact          |

---

## 15. Local Development, Simulation, Scripts & CI

### Quick Start (Local Node + Docker Infra)

```bash
cp .env.example .env            # defaults use mock WhatsApp + built-in rules engine
npm install                     # also runs `prisma generate`
docker compose up -d postgres redis reporting-service
npm run db:migrate:deploy
npm run db:seed
npm run dev                     # Terminal 1: API on http://localhost:9000
npm run dev:worker              # Terminal 2: Worker
tail -f storage/mock-whatsapp-outbox.jsonl   # Terminal 3: inspect mock replies
```

Simulate signed inbound WhatsApp webhooks locally:

```bash
npm run simulate -- --text "hi"
npm run simulate -- --button consent:accept
npm run simulate -- --text "Spent 200 on lunch"
npm run simulate -- --text "Generate my report for this month"
```

Or run the entire stack in Docker:

```bash
docker compose up -d --build
```

### Key Scripts (`package.json` & `scripts/`)

| Command                                                                    | Script / Action                                                                  |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `npm run dev` / `npm run dev:worker`                                       | Watch-mode API / worker (`tsx`)                                                  |
| `npm run build` / `npm start` / `npm run start:worker`                     | Compile to `dist/` and run compiled JS                                           |
| `npm run typecheck` · `npm run lint` · `npm run format`                    | TypeScript check, ESLint, Prettier                                               |
| `npm test` · `npm run test:unit` · `npm run test:integration`              | Vitest suites (integration/E2E require `TEST_DATABASE_URL` & `TEST_REDIS_URL`)   |
| `npm run test:reporting`                                                   | Runs `reporting-service/.venv/bin/python -m pytest -q`                           |
| `npm run eval:ai`                                                          | Scores interpretation accuracy against `tests/eval/interpretation-cases.json`    |
| `npm run simulate -- ...`                                                  | Posts a validly HMAC-signed fake Meta webhook to localhost                       |
| `npm run whatsapp:send-test -- ...`                                        | Smoke-tests real Meta credentials by sending one message                         |
| `npm run whatsapp:templates [-- --status\|--create]`                       | Prints, checks, or submits Meta utility templates                                |
| `npm run preflight [-- --public-url URL --ai-call]`                        | Read-only go-live verification (sends no WhatsApp messages)                      |
| `npm run load-test -- --users N --messages M`                              | Concurrent webhook load test (mock mode only; cleans up test `wa_id`s)           |
| `npm run fixtures:reports`                                                 | Regenerates Node→Python contract fixtures in `reporting-service/tests/fixtures/` |
| `npm run db:migrate:dev` / `db:migrate:deploy` / `db:seed` / `db:app-role` | Prisma migrations, system category seed, runtime DB role setup                   |

### CI Pipeline (`.github/workflows/ci.yml`)

Runs on pushes to `main` and all pull requests using Ubuntu 24.04 with PostgreSQL 17 and Redis 7.4 services:

1. Installs Node 24, Python 3.12, and `fonts-dejavu-core`
2. Runs `npm ci`, `typecheck`, `lint`, `prettier --check .`
3. Runs `npm run eval:ai -- --min-intent 1 --min-fields 1` (verifies 100% baseline accuracy on rules engine)
4. Runs `prisma migrate deploy` and `npm run db:seed`
5. Installs reporting-service dependencies, runs `pytest -q`, starts `uvicorn` on `:8000`
6. Runs `npm test` (unit + integration + live report E2E tests)
7. Runs `npm run build`
8. Builds both Docker images (`moneymate-backend` runtime target and `moneymate-reporting`)

---

## 16. Production Deployment & Operations

1. **Host:** Ubuntu 24.04 VM (2 vCPU / 4 GB RAM min). Allow inbound **80/443** (plus restricted SSH). Point `MONEYMATE_DOMAIN` DNS at the VM.
2. **Environment:** Copy `.env.example` to `.env` (`chmod 600 .env`) with `NODE_ENV=production`, `WHATSAPP_PROVIDER=meta`, real Meta secrets, strong `POSTGRES_PASSWORD`, `APP_DATABASE_PASSWORD` (≥ 16 chars), `REPORTING_SERVICE_API_KEY` (`openssl rand -hex 24`), `MONEYMATE_DOMAIN`, and optionally `AI_PROVIDER=openai` + OpenAI keys.
3. **Start / Upgrade:**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```
   `migrate` runs automatically before `backend` and `worker` start. Graceful shutdown drains in-flight HTTP requests (`stop_grace_period: 20s`) and active worker jobs (`stop_grace_period: 30s`).
4. **Scale Workers:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --scale worker=3`. Redis locks, `notification_logs` dedupe keys, compare-and-set recurring advances, BullMQ job schedulers, and the shared outbound send limiter keep multi-replica execution safe.
5. **Verify:** Run `npm run preflight -- --public-url https://$MONEYMATE_DOMAIN --ai-call` (read-only).
6. **Backups (`deploy/backup.sh`):** Nightly cron runs `pg_dump -Fc`, verifies the archive with `pg_restore --list`, enforces `chmod 700`/`600`, and prunes backups older than 14 days. Copy archives off the VM and encrypt at rest. Restore command is documented in the script header.

---

## 17. Existing Documentation Index

For deeper design rationale and specifications on individual areas, see:

- [README.md](README.md) — Quick overview, local setup, and troubleshooting table
- [docs/PRD.md](docs/PRD.md) — Product requirements, user journeys, NFRs
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Detailed architecture diagrams and design narrative
- [docs/DATABASE.md](docs/DATABASE.md) — ERD, entity reference, invariants, indexes
- [docs/FINANCIAL_CALCULATIONS.md](docs/FINANCIAL_CALCULATIONS.md) — Exact calculation specifications
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — Detailed environment variable guide
- [docs/TESTING.md](docs/TESTING.md) — Test strategy, test matrix, and pending live verification items
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestone history and external credential checklist
- [docs/DECISIONS.md](docs/DECISIONS.md) — Spec conflicts, resolutions, and architectural decisions
- [docs/SECURITY.md](docs/SECURITY.md) — Threat model, control checklist, review findings, residual risks
