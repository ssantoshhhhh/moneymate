# MoneyMate — System Architecture

Covers deliverables: high-level architecture (§1–3), backend module structure
(§4), WhatsApp integration flow (§5–6), AI message-processing flow (§7) and
Excel/PDF report architecture (§8). Data model: [DATABASE.md](DATABASE.md).
Calculations: [FINANCIAL_CALCULATIONS.md](FINANCIAL_CALCULATIONS.md).

---

## 1. High-level architecture

```mermaid
flowchart LR
  U[WhatsApp user] <--> META[Meta WhatsApp Cloud API]
  META -- webhook POST (HMAC signed) --> PROXY[Caddy / HTTPS]
  PROXY --> API[Node.js API<br/>Express]
  API -- enqueue --> Q[(Redis / BullMQ)]
  Q --> W[Node.js workers<br/>same codebase]
  W --> AI[AI layer<br/>OpenAI]
  W --> BL[Business services]
  BL --> DB[(PostgreSQL)]
  BL -- ReportPayload JSON --> RS[Python reporting service<br/>openpyxl · ReportLab]
  RS -- XLSX / PDF bytes --> BL
  BL --> FS[(Report file store<br/>volume, 72h expiry)]
  W -- send / upload media --> META
  SCH[Scheduler<br/>BullMQ repeatable jobs] --> Q
```

### Runtime processes

| Process             | Responsibility                                                                                 | Scales by                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `api`               | Webhook verification, signature check, dedupe insert, enqueue, health. No AI or heavy DB work. | Horizontal (stateless).                                                       |
| `worker`            | Message pipeline, AI calls, business operations, report orchestration, outbound sends.         | Concurrency + replicas. Per-user ordering via Redis lock + DB ordering check. |
| `scheduler`         | Enqueues recurring/budget/summary/retention jobs on cron. Single leader.                       | One instance.                                                                 |
| `reporting-service` | Stateless renderer + integrity verifier (Python, FastAPI). Internal network only.              | Replicas.                                                                     |
| `postgres`, `redis` | State.                                                                                         | Vertical (v1).                                                                |

The same image runs `api` (`dist/server.js`) and `worker` (`dist/worker.js`).
The scheduler is not a separate process: with `ENABLE_SCHEDULER=true` each
worker upserts the BullMQ job schedulers (1-minute tick, hourly maintenance);
BullMQ creates one job per tick no matter how many workers run.

### Core invariants

1. **AI never touches the database.** It returns JSON that is schema-validated,
   then business services decide what to do.
2. **Every query is user-scoped.** Repositories take `userId` as a required
   first argument; DB triggers reject cross-user references.
3. **All money math is backend, decimal-safe** (`decimal.js` / `NUMERIC`).
4. **Every side effect is idempotent** (unique keys on message id, recurrence
   date, notification dedupe key).
5. **Success is reported only after it happened** (e.g. "report attached" only
   after Meta accepts the send).

---

## 2. Layering

```
HTTP / queue adapters   →  controllers, webhook handler, job processors
Application services    →  orchestrate a use case (RecordTransaction, GenerateReport)
Domain services         →  pure logic: calculators, date-range parser, amount normaliser
Repositories            →  Prisma access, always scoped by userId
Infrastructure adapters →  WhatsAppProvider, AiProvider, ReportRenderer, FileStore, Clock
```

Dependencies point downwards only. Infrastructure is behind interfaces
(ports) so tests and local dev use mock adapters (`WHATSAPP_PROVIDER=mock`,
`AI_PROVIDER=mock`). Wiring happens in one composition root (`src/server.ts`,
later `src/container.ts`) using constructor injection — no DI framework.

---

## 3. Request lifecycle (inbound text message)

```mermaid
sequenceDiagram
  participant M as Meta
  participant A as API
  participant R as Redis/BullMQ
  participant W as Worker
  participant AI as AI layer
  participant S as Services
  participant D as PostgreSQL
  M->>A: POST /webhooks/whatsapp (X-Hub-Signature-256)
  A->>A: verify HMAC over raw body (timing-safe)
  A->>D: INSERT whatsapp_messages (wa_message_id UNIQUE) ON CONFLICT DO NOTHING
  alt new message
    A->>R: enqueue process-message {messageId} (jobId = wa_message_id)
  end
  A-->>M: 200 OK (< 1s)
  R->>W: job
  W->>S: resolve/register user, check consent & rate limit
  W->>S: command? (/month) → CommandRouter (no AI)
  W->>AI: else classify + extract (structured output)
  AI-->>W: JSON
  W->>W: Zod validate + guards (amount provenance, dates)
  W->>S: execute intent (DB transaction + audit log)
  S->>D: write
  W->>M: send reply (interactive buttons where useful)
  W->>D: outbound message row, status ACCEPTED (Meta wamid)
  M->>A: status webhooks (sent/delivered/read/failed) → update row
```

---

## 4. Backend module structure

```
src/
  app.ts                      Express factory (pure, injectable)
  server.ts                   composition root, HTTP server, graceful shutdown
  config/
    environment.ts            Zod-validated env (only reader of process.env)
    database.ts               Prisma client factory (adapter-pg) + ping
    whatsapp.ts               WhatsApp config slice            (Phase 2)
    openai.ts                 OpenAI config slice              (Phase 3)
  middleware/
    error-handler.ts          AppError → JSON, hides internals
    webhook-verification.ts   X-Hub-Signature-256 HMAC check   (Phase 2)
    rate-limiter.ts           per-IP (HTTP) / per-user (worker)(Phase 2)
  modules/
    health/                   liveness/readiness
    users/                    registration, profile, consent, export, deletion
    accounts/                 accounts, opening balances
    categories/               system + custom categories, resolver
    transactions/             CRUD, search, undo, transfers, refunds, dedupe
    budgets/                  budgets, utilisation, threshold alerts
    recurring/                schedules, occurrence engine
    goals/                    savings goals, contributions, milestones
    whatsapp/
      whatsapp.provider.ts    interface WhatsAppProvider
      meta-cloud.provider.ts  Graph API implementation
      mock.provider.ts        in-memory/logging implementation
      webhook.controller.ts   GET verify / POST receive
      webhook.parser.ts       Zod schema for Meta payloads
      message-sender.ts       retries, 24h-window/template routing
      formatters/             reply templates (₹ formatting, lists)
    conversation/             pipeline, ConversationState, confirmations
    commands/                 command.router.ts (registry) + *.commands.ts (one small handler per command)
    ai/
      ai.provider.ts          interface AiProvider
      rules.provider.ts       production default: deterministic rules engine
      rule-based.interpreter.ts  entry: ordered intent detectors, then transactions
      rules/                  intent-detectors · transactions (+ end-of-day lists) · text-features · goal-phrases
      hybrid-rules-ocr.provider.ts  rules + local OCR (reporting service) for receipt images
      local-ocr.client.ts     HTTP client for POST /ocr/receipt
      openai.provider.ts      optional
      mock.provider.ts        tests: rules + media fixtures
      schemas/                Zod schemas = structured-output contracts
      prompts/                versioned system prompts
      guards/                 amount provenance, date sanity
    insights/                 query planner → calculators → AI explanation
    reports/
      report.controller.ts    (internal) report requests
      report.service.ts       orchestration + delivery
      report.repository.ts
      report-calculator.service.ts   single source of truth for metrics
      report-date-parser.service.ts  "December", "last 90 days", "01-11 to 15-12"
      report-payload.builder.ts      → ReportPayload v1
      excel/ pdf/             renderer client (HTTP to reporting-service)
    voice/                    media download → transcription → pipeline
    conversation/receipt.handler.ts  media download → dedupe → extraction → confirm
    notifications/            preferences, daily/monthly summaries, NotificationLog
    jobs/                     BullMQ queues, processors, scheduler
  shared/
    errors/  types/  constants/  validators/
    utils/   logger.ts, money.ts (decimal), dates.ts (tz), ids.ts
  generated/prisma            (generated, git-ignored)

reporting-service/            Python (Phase 5)
  app/main.py                 FastAPI: POST /render/xlsx, /render/pdf, /ocr/receipt, GET /health
  app/ocr/                    local OCR: image · engine (PaddleOCR) · lines · numbers · dates
                              · classify · upi (Branch A) · receipt (Branch B) · pipeline
  app/excel_generator.py      8-sheet workbook
  app/pdf_generator.py
  app/report_calculator.py    independent re-aggregation (verifier)
  app/validators.py           payload schema + reconciliation + workbook checks
```

---

## 5. WhatsApp integration flow

### 5.1 Endpoints

| Method | Path                 | Purpose                                                                             |
| ------ | -------------------- | ----------------------------------------------------------------------------------- |
| `GET`  | `/webhooks/whatsapp` | Meta verification: compare `hub.verify_token` (timing-safe) → echo `hub.challenge`. |
| `POST` | `/webhooks/whatsapp` | Messages + statuses. Requires valid `X-Hub-Signature-256`.                          |

Only these and `/health*` are exposed publicly (Caddy allow-list). Everything
else returns 404 at the proxy.

### 5.2 Inbound processing

1. **Signature**: HMAC-SHA256 of the **raw body** with `WHATSAPP_APP_SECRET`,
   compared with `crypto.timingSafeEqual`. Invalid → `401`, nothing stored.
2. **Parse**: Zod schema for `entry[].changes[].value.{messages,statuses,contacts}`.
   Unknown shapes are logged (structure only) and acknowledged.
3. **Phone-number guard**: `metadata.phone_number_id` must equal ours.
4. **Dedupe**: `INSERT … ON CONFLICT (wa_message_id) DO NOTHING`; job id =
   `wa_message_id` so BullMQ also refuses duplicates.
5. **Ack 200** immediately; processing is async.
6. **Worker**: map `wa_id` → user (auto-register), update `last_inbound_at`,
   mark read, route by type: text / interactive reply / audio / image /
   unsupported.
7. **Per-user ordering** (BullMQ OSS has no job groups): a Redis mutex per
   sender (`SET NX PX`, compare-and-delete release) allows one active message
   per user, and the worker defers a message while an _older_ message from the
   same sender is still pending (ordered by Meta timestamp; rows stuck > 2 min
   no longer block). Deferral uses `moveToDelayed` (150–250 ms), not a retry.
8. **Consent gate**: until the user taps _I agree_ on the privacy notice
   (`PRIVACY_NOTICE_VERSION`), nothing they send is interpreted or stored as
   financial data; they get the consent prompt again.
9. **Per-user rate limit**: fixed one-minute window in Redis
   (`USER_RATE_LIMIT_PER_MINUTE`); the first rejected message gets one
   "slow down" reply, later ones are ignored silently.
10. **Recovery**: a sweeper re-enqueues inbound rows still `RECEIVED` after
    60 s (covers "DB insert succeeded, Redis enqueue failed") and retries
    failed-before-claim jobs. After the last failed attempt the row is marked
    `FAILED` and the user is told honestly that the message wasn't processed.

### 5.3 Outbound

- `WhatsAppProvider` interface: `send(to, OutboundMessage)` where the message
  is `text | buttons | list | template | document`, plus `uploadMedia`,
  `downloadMedia`, `markRead`. Payload limits (button titles ≤ 20 chars, ≤ 3
  buttons, body ≤ 4096/1024…) are validated locally; the mock provider runs
  the same validation.
- **Idempotent replies**: each reply row is tagged `(replyTo = inbound id,
replySeq)`; a retried inbound job never sends the same reply twice.
  Delivery remains at-least-once across a crash _between_ the Meta call and
  the DB update (inherent; documented).
- Each outbound message is a `whatsapp_messages` row: `QUEUED` → `ACCEPTED`
  (Graph API returned a wamid) → `SENT/DELIVERED/READ/FAILED` from status
  webhooks.
- **Retries**: exponential backoff with jitter on 429/5xx and Meta throughput
  errors (codes 130429, 131056); no retry on 4xx validation errors.
- **Rate limits**: the outbound BullMQ worker uses a Redis-backed global
  limiter (`WHATSAPP_MAX_SENDS_PER_SECOND`) shared by all worker replicas,
  kept below Meta's throughput tier.
- **Status webhooks** go through their own queue: a status can overtake the
  send response that stores the wamid, so "not found" is retried with
  backoff; statuses only move forward (`SENT < DELIVERED < READ`, `FAILED`
  terminal).
- **24 h window**: `message-sender` checks `last_inbound_at`; outside the
  window only approved templates are sent (DECISIONS A3).

### 5.4 Documents

`uploadMedia(file, mime)` → media id → `sendDocument({ mediaId, filename,
caption })`. The report row is marked `SENT` only when the send call returns a
wamid, `DELIVERED` on the status webhook. Upload/send failures are retried, then
the user gets an honest "I couldn't deliver your report — try again" message.

### 5.5 Templates to register in WhatsApp Manager

Defined in `src/modules/notifications/templates.ts` (single source of truth)
and submitted with `npm run whatsapp:templates -- --create`:
`daily_summary`, `monthly_summary`, `budget_alert`, `recurring_confirm`
(with _Yes, record it_ / _Skip_ quick replies whose payloads are set per
send), `recurring_upcoming`, `recurring_recorded`. All Utility category,
English. Goal milestones and deletion notices are always replies inside the
window, so they need no template.

### 5.6 Provider abstraction

Swapping to another BSP (e.g. Twilio, Gupshup) means one new class
implementing `WhatsAppProvider` + a webhook parser; no business code changes.

---

## 6. Conversation pipeline

```mermaid
flowchart TD
  IN[Inbound message] --> T{type}
  T -- audio --> STT[download → transcribe] --> TXT
  T -- image --> OCR[download → sha256 dedupe → local OCR or vision receipt extract] --> CONF
  T -- interactive reply --> BTN[resolve ConversationState by context id] --> EXEC
  T -- text --> TXT[text]
  TXT --> CS{open ConversationState?}
  CS -- yes --> MERGE[AI: complete pending payload] --> VAL
  CS -- no --> CMD{starts with / ?}
  CMD -- yes --> ROUTER[CommandRouter - no AI] --> EXEC
  CMD -- no --> AIX[AI classify + extract] --> VAL
  VAL[Zod + guards] --> AMB{ambiguous / low confidence / requires_confirmation?}
  AMB -- missing fields --> ASK[ask clarification; save state AWAITING_CLARIFICATION]
  AMB -- uncertain --> CONF[confirm buttons; save state AWAITING_CONFIRMATION]
  AMB -- clear --> EXEC[execute intent in DB transaction + audit]
  EXEC --> REPLY[format reply → send]
```

`ConversationState` (one per user) expires after 15 minutes; a new unrelated
message clears it.

---

## 7. AI message-processing flow

### 7.1 Contract

The model is called with **structured outputs** (JSON schema generated from
the Zod schema) and **tools** for read-only lookups. Output:

```ts
type AiResult = {
  intent:
    | 'CREATE_TRANSACTION'
    | 'UPDATE_TRANSACTION'
    | 'DELETE_TRANSACTION'
    | 'GET_BALANCE'
    | 'GET_TRANSACTIONS'
    | 'GET_REPORT'
    | 'SET_BUDGET'
    | 'GET_BUDGET'
    | 'CREATE_SAVINGS_GOAL'
    | 'GET_FINANCIAL_INSIGHTS'
    | 'GET_RECURRING_TRANSACTIONS'
    | 'HELP'
    | 'UNKNOWN';
  transactions?: Array<{
    amount_text: string; // exactly as written: "20k", "5 thousand"
    amount: string; // normalised decimal string "20000.00"
    currency: string; // ISO, default user currency
    type: 'INCOME' | 'EXPENSE' | 'REFUND' | 'TRANSFER';
    category: string | null; // must be one of the user's categories
    description: string | null;
    merchant: string | null;
    payment_method: PaymentMethod | null;
    date_text: string | null; // "yesterday"
    transaction_date: string | null; // YYYY-MM-DD resolved with user TZ
  }>;
  report?: {
    period_text: string;
    start_date: string | null;
    end_date: string | null;
    format: 'XLSX' | 'PDF';
    scope: ReportScope;
    category: string | null;
  };
  budget?: { category: string | null; amount: string };
  goal?: { name: string; target_amount: string; target_date: string | null };
  missing_fields: string[];
  clarification_question: string | null;
  requires_confirmation: boolean;
  confidence: number; // 0..1
};
```

### 7.2 Context given to the model

Current date/time **in the user's timezone**, user currency, the user's
category list, the pending `ConversationState` (if any), and the last 3
messages. Never other users' data, never raw DB rows beyond what the intent
needs.

### 7.3 Backend guards (after Zod validation)

| Guard             | Rule                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amount provenance | `normaliseAmount(amount_text) === amount`, and `amount_text` occurs in the source text/transcript. Otherwise → clarification. _Never invent an amount._           |
| Amount bounds     | `0 < amount ≤ 10,000,000` (configurable) else confirm.                                                                                                            |
| Date              | Re-resolve `date_text` deterministically when possible (today/yesterday/weekday/DD-MM-YYYY); mismatch → confirm. Future → reject/confirm. > 1 year old → confirm. |
| Category          | Must match an existing category (case-insensitive) else → "Other" + confirm, or offer to create custom.                                                           |
| Type sanity       | TRANSFER needs no category; REFUND needs expense category.                                                                                                        |
| Duplicates        | Same amount + category + date within 2 min of a previous record → confirm.                                                                                        |
| Confidence        | `< 0.7` or `requires_confirmation` → confirm buttons.                                                                                                             |

### 7.4 Insights (`GET_FINANCIAL_INSIGHTS`)

Two-step, grounded:

1. Model picks **tools** (`get_totals`, `get_category_breakdown`,
   `compare_periods`, `get_top_transactions`, `get_unusual_expenses`) with
   arguments; the backend executes them with user scoping.
2. Model receives only the computed results and writes the explanation. A
   post-check verifies every number in the reply appears in the tool results;
   otherwise the reply is regenerated or falls back to a template.

### 7.5 Cost & resilience

Slash commands and button replies bypass AI. Timeouts (10 s) and two retries;
on AI outage the bot replies honestly and suggests commands. Prompt versions
are recorded with each AI-created transaction (audit `after.meta`).

---

## 7.6 Implementation map

| Concern                                            | File                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| Contract (Zod + JSON Schema)                       | `src/modules/ai/ai.contract.ts`                                     |
| OpenAI (structured outputs, tools, STT, vision)    | `src/modules/ai/openai.provider.ts`                                 |
| Rules engine (production default + fallback)       | `src/modules/ai/rule-based.interpreter.ts`, `src/modules/ai/rules/` |
| Guards (provenance, dates, categories, duplicates) | `src/modules/transactions/transaction-guards.ts`                    |
| Routing, buttons, voice                            | `src/modules/conversation/conversation.service.ts`                  |
| Receipt photos / payment screenshots               | `src/modules/conversation/receipt.handler.ts`                       |
| Intent handlers                                    | `src/modules/conversation/intent-handlers.ts`                       |
| Slash commands                                     | `src/modules/commands/` (`command.router.ts` + `*.commands.ts`)     |
| Pending confirmations / clarifications             | `src/modules/conversation/state.service.ts`                         |

## 8. Excel / PDF report architecture

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Date parser
  participant C as ReportCalculator (Node)
  participant D as PostgreSQL
  participant R as reporting-service (Python)
  participant F as File store
  participant M as Meta
  W->>P: "December 2026" / "01-11-2026 to 15-12-2026"
  P-->>W: {start, end, type} (inclusive, user TZ) or clarification
  W->>D: existing report with same params & dataVersion? → reuse file
  W->>D: SELECT user-scoped rows in [start, end+1)
  W->>C: compute metrics (decimal) + self-reconcile
  C-->>W: ReportPayload v1
  W->>R: POST /render/xlsx (API key, payload)
  R->>R: validate schema → re-aggregate & compare → render → reopen & verify sheets
  R-->>W: bytes + sha256 + checks[]
  W->>F: store (0600, random key, expires 72h)
  W->>M: upload media → send document + caption
  W->>D: generated_reports UPLOADED (+ outbound message id)
  M->>W: send accepted (wamid) -> SENT; status webhook delivered -> DELIVERED
```

### 8.1 Interface: `ReportPayload` v1 (Node → Python)

```jsonc
{
  "schemaVersion": 1,
  "reportId": "uuid",
  "meta": { "title": "December 2026 Financial Report", "type": "MONTHLY", "scope": "FULL",
            "startDate": "2026-12-01", "endDate": "2026-12-31", "timezone": "Asia/Kolkata",
            "currency": "INR", "generatedAt": "2026-12-26T18:00:00Z", "userDisplayName": "…" },
  "summary": { "totalIncome": "35000.00", "totalExpenses": "18500.00", "totalRefunds": "0.00",
               "totalTransfersOut": "5000.00", "netCashFlow": "16500.00",
               "openingBalance": null, "closingBalance": null, "savingsAmount": "16500.00",
               "savingsRate": "0.4714", "transactionCount": 42, "averageDailyExpense": "596.77",
               "highestExpense": { "id": "…", "amount": "4000.00", "description": "…" },
               "highestExpenseCategory": "Rent" },
  "transactions": [ { "id": "…", "date": "2026-12-01", "time": null, "description": "…",
                      "merchant": null, "type": "EXPENSE", "category": "Food",
                      "amount": "200.00", "currency": "INR", "paymentMethod": "UPI",
                      "source": "TEXT", "createdAt": "…" } ],
  "categoryBreakdown": [ … ], "daily": [ … every date … ],
  "income": [ … ], "expenses": [ … ],
  "budgets": { "available": true, "rows": [ … ] },
  "recurring": { "rows": [ … scheduled, NOT actual … ] },
  "excludedForeignCurrency": [ … ]
}
```

All money values are **strings** (decimal), parsed with Python `Decimal`.
Transport: internal HTTP, `X-API-Key: REPORTING_SERVICE_API_KEY`, 20 MB
limit, reporting service not published outside the Docker network.

### 8.2 Workbook (openpyxl)

| Sheet                | Content                                                                                                                   | Charts                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1 Executive Summary  | Title, period, generated-at, headline metrics (static verified values), notes (balance availability, excluded currencies) | Income vs Expenses (bar), Category distribution (pie/doughnut), Spending trend (line) |
| 2 All Transactions   | Excel Table, frozen header, filters, ₹ format, DD-MM-YYYY, conditional fill by type, totals row (`SUBTOTAL`)              | —                                                                                     |
| 3 Category Breakdown | total, %, count, avg, max, min                                                                                            | Bar                                                                                   |
| 4 Daily Breakdown    | every date in range incl. zero days                                                                                       | Line                                                                                  |
| 5 Income Analysis    | per income category                                                                                                       | —                                                                                     |
| 6 Expense Analysis   | per expense category, % contribution                                                                                      | —                                                                                     |
| 7 Budget Analysis    | allocated / actual / remaining / utilisation / status; red when exceeded; "No budgets set" when none                      | Bar                                                                                   |
| 8 Recurring          | scheduled items, clearly labelled _"Scheduled — not included in totals"_                                                  | —                                                                                     |

A hidden `_checks` sheet holds `SUMIFS` reconciliation formulas (e.g. income
on Sheet 2 = income on Sheet 1) for users who audit in Excel.

### 8.3 Integrity checks (block delivery on failure)

Node (before render): Σincome rows = totalIncome; Σexpense rows = totalExpenses;
Σcategory = totalExpenses; Σdaily = totals; no row outside range; every row
`userId` = requester; no TRANSFER in income/expense; refund rule applied.
Python (after receiving): repeats the same sums independently; after writing,
reopens the file and verifies sheet names, row counts, table refs, chart count.

### 8.4 Storage, history, staleness

Files stored under `REPORT_STORAGE_DIR/<userId>/<random>.xlsx` (0600),
expired by a retention job after `REPORT_RETENTION_HOURS`. `data_version` =
SHA-256 over `(count, max(updated_at), Σamount)` of the user's rows in range
(including soft-deleted). "Send my last report" reuses a file only if
`data_version` still matches and it hasn't expired; otherwise regenerates.
No public URLs: files are delivered only through WhatsApp media upload.

### 8.5 PDF

Same `ReportPayload`, rendered with ReportLab: summary, income vs expense,
category table + chart, daily/monthly trend, plain-language observations
(computed by backend rules, e.g. "Food is 32 % of spending, up from 25 %").
Shared palette/typography constants with the Excel generator.
