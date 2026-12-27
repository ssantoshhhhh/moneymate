# Architectural Decisions, Conflicts & Open Questions

This file records every place where the master specification was ambiguous,
self-conflicting, or silent, and the decision taken. Items marked **OPEN** need
a product-owner answer before the phase that depends on them.

---

## A. Conflicts found in the specification

### A1. Two calculators (Node vs Python) — RESOLVED

The spec says _"All financial calculations must be implemented in backend
services"_ and also lists `reporting-service/app/report_calculator.py`.
Two independent calculators would drift.

**Decision:** The Node backend is the **single source of truth**. It computes
every metric and sends a fully-computed `ReportPayload` (rows + aggregates) to
the Python service. Python only _renders_. `report_calculator.py` becomes a
**verifier**: it independently re-aggregates the rows it received and refuses to
render if any total differs from the payload by even 0.01. That turns the
duplicate into the "Report Integrity" check (§10.G) instead of a second
source of truth.

### A2. "Timezone-aware half-open interval" vs "transaction date" — RESOLVED

Many transactions have no known time ("spent 300 yesterday"). Storing a
`timestamptz` would force us to invent a time (violates "never assume missing
details").

**Decision:** `transaction_date DATE` is the user's local calendar date (the
reporting key); `transaction_time TIME NULL` is stored only when known; the
`timezone` used is stored on each row. A report for _1 Nov – 15 Dec_ runs
`transaction_date >= '2026-11-01' AND transaction_date < '2026-12-16'` — a
half-open interval computed in the user's timezone. Instants such as
`created_at` remain `timestamptz`.

### A3. Proactive notifications vs WhatsApp 24-hour window — **OPEN (needs Meta setup)**

Daily summaries, monthly summaries, budget alerts, recurring reminders and goal
milestones are _business-initiated_. WhatsApp only allows free-form messages
within 24 h of the user's last message; outside it, only **pre-approved
template messages** may be sent, and these are billed per message by Meta.

**Decision:** Every proactive notification is implemented as a template with a
free-form fallback when inside the window (tracked via `users.last_inbound_at`).
**Action required:** templates must be created and approved in WhatsApp
Manager (list in `docs/ARCHITECTURE.md §6.5`). Until approved, proactive
notifications outside the window are recorded as `SKIPPED` in
`notification_logs` — never silently dropped and never sent in violation.

### A4. Excel formulas vs cached values — RESOLVED (with caveat)

openpyxl writes formulas **without cached results**. Desktop Excel recalculates
on open, but WhatsApp's in-app document preview and several mobile viewers
display formulas as blank/0.

**Decision:** Headline figures (Executive Summary) are written as **static
values** computed and verified by the backend. Formulas are used for row
totals, percentage columns and reconciliation cells, and the workbook sets
`fullCalcOnLoad`. Optional Phase 9 hardening: run LibreOffice headless in the
reporting container to populate cached values (+~400 MB image) — deferred.

### A5. Fixed list of 11 entities vs requirements that need more — RESOLVED

Several requirements cannot be met idempotently with only the 11 listed
entities. Added (spec says the structure "may evolve"):

| Added entity              | Why                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ConversationState`       | Pending confirmations / clarifications across messages (§8).                                             |
| `NotificationLog`         | Idempotent notifications: unique `dedupe_key` per budget threshold/period, per daily summary (§12, §18). |
| `SavingsGoalContribution` | Goal progress history; current amount is not inferred from balances (§14).                               |

### A6. "Linked transfer records" — RESOLVED

**Decision:** a transfer is **two `TRANSFER` rows** (an `OUT` leg and an `IN`
leg) sharing `transfer_group_id`, created in one DB transaction. A DB CHECK
guarantees only TRANSFER rows carry a group id; a partial unique index allows
at most one leg per direction. A transfer to an untracked destination
(e.g. "transferred 5000 to my savings account" when no savings account exists)
creates only the `OUT` leg and the bot offers to create the account.
Transfers never appear in income/expense totals.

---

## B. Missing or ambiguous requirements (decisions taken)

| #   | Gap                                                                                         | Decision                                                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | **Refund semantics.** Is a refund income?                                                   | No. `REFUND` is tracked separately and reduces _net_ expenses: `net_expenses = expenses − refunds`. Refunds use an **expense** category (inherited from `refund_of_id` when linked). Shown as its own column/line in every report.                                                                      |
| B2  | **"My friend returned 1000" / "Paid dad 2000"** — loans & person-to-person money.           | No lending/debt module in v1. These are flagged `requires_confirmation=true` and the bot asks: _income, expense, or repayment of money you lent?_ A repayment is recorded as `INCOME/Other` with description "Repayment". **OPEN:** add a Debts module (lent/borrowed) in a later phase?                |
| B3  | **Multi-currency.** No FX source is specified.                                              | Transactions keep their own currency. Totals aggregate only the user's preferred currency; other-currency rows are listed separately with a note and are **never converted** (no fabricated FX rates).                                                                                                  |
| B4  | **Balance without accounts.**                                                               | `/balance` shows per-account balances only for accounts with an `opening_balance` + `opening_balance_date`. Otherwise it shows **net cash flow since first record**, explicitly labelled as such.                                                                                                       |
| B5  | **Recurring auto-recording** could fabricate money movement (e.g. salary not yet received). | Default `mode = REMIND`: the bot asks "Did you pay Rent ₹15,000 today?" with Yes/No buttons. `AUTO` is opt-in per schedule. Scheduled future payments never count as actual expenses.                                                                                                                   |
| B6  | **Account deletion vs audit retention.**                                                    | Right to erasure wins: deletion hard-deletes the user and _all_ owned rows (FK cascade), including audit logs and report files. A data export is offered first. 7-day grace period (`DELETION_REQUESTED`) with "undo". Aligns with India's DPDP Act 2023 — **OPEN:** legal review of retention periods. |
| B7  | **Message content retention.**                                                              | Inbound text/transcripts are stored for context and dedupe, purged after 90 days by a retention job; media binaries are never persisted beyond processing.                                                                                                                                              |
| B8  | **Indian number formats** ("20k", "5 thousand", "1.5 lakh", "₹1,00,000").                   | Deterministic amount normaliser in the backend; the AI returns the amount _as it appears_ plus a normalised value, and the backend checks the normalised value is derivable from the source text (guards "never invent an amount").                                                                     |
| B9  | **Future-dated transactions.**                                                              | Rejected unless the user confirms; "tomorrow I will pay rent" is offered as a recurring/reminder instead. Dates older than 1 year require confirmation.                                                                                                                                                 |
| B10 | **Category for "Transferred to savings"**                                                   | None — transfers have no category (DB-enforced).                                                                                                                                                                                                                                                        |
| B11 | **Hinglish / regional languages.**                                                          | v1 targets English + common Hinglish phrasing ("kharcha", "diye"). Replies are English. Full multilingual support is **OPEN**.                                                                                                                                                                          |
| B12 | **Who may use the bot?**                                                                    | Anyone who messages the number is auto-registered (per spec) but must accept the privacy notice (one-tap button) before any financial data is stored. Blocked users receive no processing.                                                                                                              |
| B13 | **Webhook latency.** Meta retries if we don't answer quickly.                               | The webhook verifies the signature, persists the raw message id (dedupe), enqueues a BullMQ job and returns `200` immediately. All AI/DB work happens in workers.                                                                                                                                       |
| B14 | **PDF library.**                                                                            | ReportLab (pure Python, no system deps) + charts rendered with matplotlib. Decided in Phase 5.                                                                                                                                                                                                          |
| B15 | **Speech-to-text model / OCR approach.**                                                    | OpenAI transcription model (configurable via `OPENAI_TRANSCRIPTION_MODEL`) for OGG/Opus voice notes; receipts use the vision-capable chat model with a strict receipt schema (no separate OCR engine).                                                                                                  |

---

## D. Phase 2 decisions

| #   | Topic                                   | Decision                                                                                                                                                                                                                                                 |
| --- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Defaults for open questions B2/B5/B6    | Not answered at Phase 2 start; proceeding with the documented defaults (confirm person-to-person money, REMIND-first recurring, full erasure with 7-day grace). Revisit before Phases 3/6/9.                                                             |
| D2  | Per-user ordering                       | BullMQ "groups" are a paid (Pro) feature. Implemented with a Redis mutex per sender + "older pending message first" DB check + short `moveToDelayed` deferrals. Measured: a 9-message burst from one user completes in order in ≈ 2.5 s.                 |
| D3  | User registration happens in the worker | The API stays a thin, fast ingest (signature → insert → enqueue). `whatsapp_messages.peer_wa_id` (new column) carries the sender until the user row exists.                                                                                              |
| D4  | Delivery semantics                      | Inbound: exactly-once _effects_ (DB unique keys + claim). Replies: idempotent per (inbound id, seq). The Meta send itself is at-least-once if a worker dies between the API call and the DB update — unavoidable without provider-side idempotency keys. |
| D5  | Consent before processing               | First contact gets a privacy notice with _I agree_ / _Privacy details_ buttons. No message content is interpreted as financial data before consent (version-tracked, audit-logged).                                                                      |
| D6  | Webhook security                        | HMAC over raw bytes, timing-safe compare, fail-closed without secret, `phone_number_id` must match ours, per-IP limiter before HMAC, challenge echo restricted to `[A-Za-z0-9_-]` as `text/plain`.                                                       |
| D7  | Graph API version                       | Default `v23.0`, configurable via `WHATSAPP_API_VERSION`. Verify the newest supported version in Meta's changelog before go-live.                                                                                                                        |
| D8  | Phase 2 replies to free text            | Honest: "I can't record transactions yet… I haven't saved this message." No financial data is created in Phase 2 (asserted by the E2E test).                                                                                                             |

## E. Phase 3–9 decisions

| #   | Topic                          | Decision                                                                                                                                                                                                      |
| --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | Intents beyond the spec list   | Added `GET_SUMMARY`, `ADD_GOAL_CONTRIBUTION`, `GET_GOALS`, `CREATE_RECURRING` - the spec's features need them and they keep handlers single-purpose.                                                          |
| E2  | Degraded mode                  | A deterministic rule-based interpreter (same JSON contract) is the dev/test AI and the fallback when OpenAI fails; replies say when it was used.                                                              |
| E3  | Amount provenance              | Every amount (transactions, budgets, goals, recurring, corrections) must equal an amount parsed deterministically from the user's own words / transcript; otherwise the bot asks.                             |
| E4  | Dates                          | The model's date is never trusted alone: the quoted phrase is re-resolved deterministically in the user's timezone; future / >1-year-old dates need confirmation.                                             |
| E5  | Confirmation triggers          | person counterparty, low confidence, large amount (> ₹10 lakh), future/old date, near-duplicate (same type/amount/date within 5 min), voice, receipt (always), untracked transfer destination.                |
| E6  | Reports run in their own queue | Rendering can take seconds; it must not hold the per-user conversation lock. The chat reply says "Generating…"; the document follows.                                                                         |
| E7  | Report reuse                   | Same user/type/scope/format/range/filters + unchanged `data_version` (transactions, budgets, schedules) + file present + not expired → reuse without re-rendering; otherwise regenerate.                      |
| E8  | Indian number format in Excel  | Conditional custom format `[>=10000000]…;[>=100000]…;…` gives `₹1,00,000.00` grouping; non-INR currencies use western grouping.                                                                               |
| E9  | PDF font                       | DejaVu Sans (contains ₹) in Docker; a font is used only if it really has U+20B9, otherwise amounts fall back to "Rs." (verified visually).                                                                    |
| E10 | Scheduler                      | BullMQ job schedulers (upserted idempotently) run a 1-minute tick and an hourly maintenance job; every notification is claimed in `notification_logs` first. Exactly-once per (type, period) across replicas. |
| E11 | Recurring                      | Occurrence advance is compare-and-set on `next_run_date`; catch-up capped at 31 occurrences; resume does not back-fill paused periods.                                                                        |
| E12 | Budget alert claiming          | Thresholds crossed together are all claimed, only the highest is sent. A refund that lowers utilisation does not re-arm an already-sent threshold that month.                                                 |
| E13 | Export format                  | WhatsApp documents don't accept `application/json`; the export is JSON uploaded as `text/plain` (`MoneyMate_Data_Export.json`) plus an all-time Excel workbook.                                               |
| E14 | Deletion during grace period   | Normal use is paused (only `/canceldelete` and `/export` work) so no new data is collected for an account the user asked to erase.                                                                            |
| E15 | Webhook limiter                | Counts only rejected requests (see SECURITY S1).                                                                                                                                                              |

## F. No LLM by default (27-12-2026)

| #   | Topic                        | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Message understanding        | The product owner's use is text only: single messages ("paid 200 to groceries") or one end-of-day message with one item per line. That does not need an LLM. The built-in deterministic rules engine (`AI_PROVIDER=rules`) is the **production default**: no external service, nothing leaves the server, ~1 ms per message, same input → same result, no per-message cost.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| F2  | OpenAI                       | Kept as an optional plug-in (`AI_PROVIDER=openai`) for voice notes, receipt photos and unusual phrasing. When it is configured and fails, the rules engine answers instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| F3  | Voice notes & receipt photos | Voice notes stay off unless OpenAI is configured ("I can only read text messages - please type it"). Receipt photos and UPI screenshots are read locally - see F6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| F4  | End-of-day lists             | A multi-line message is read line by line: each line with an amount is one transaction; bullets/numbering are ignored; header lines ("Yesterday", "Income:", "Spent today:") set the date/type for the lines below; a bare "item amount" line is an expense unless it is clearly income; "2 samosa 30" reads 2 as a quantity; max 50 items per message. One Undo removes the whole batch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| F6  | Local OCR (27-12-2026)       | With `AI_PROVIDER=rules` and the reporting service configured, images go to `POST /ocr/receipt` in the reporting service: PaddleOCR 3.8 (PP-OCRv5 mobile det + English rec, CPU, models baked into the image) plus deterministic parsers - Branch A for PhonePe/Google Pay/Paytm screenshots (amount, payee, income vs expense, UTR, date), Branch B for paper receipts (OpenCV grayscale → deskew → CLAHE, then TOTAL-label ↔ rightmost-box-on-the-same-row matching). Images are decoded in memory only; logs carry counts and timings only. The result is re-validated against `receiptSchema`, and the existing confirmation step and SHA-256 dedupe still apply. Live finding: the model reads `₹` as `F` or drops it, so a leading `2` is only stripped when another copy of the amount proves it was the symbol. Costs: +~1.2 GB image, ~2 s per screenshot and ~4 s per receipt on CPU. `paddlepaddle` is pinned to 3.2.2, the newest release with Linux aarch64 wheels. |
| F5  | Unrecognised items           | Recorded under _Other_ with a note ("change category to …"), not rejected - the amount and date are still exact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## G. Code structure (27-12-2026)

| #   | Topic                 | Decision                                                                                                                                                                                                                                                                       |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1  | Branch chains         | Long if/else or switch chains become ordered tables of small named steps: slash commands (`commands/*.commands.ts` registered in `command.router.ts`, duplicate names rejected), intent detectors (`ai/rules/intent-detectors.ts`), date and period rules (`date-phrases.ts`). |
| G2  | Guardrails            | ESLint fails on complexity > 30, functions > 150 lines, > 6 parameters, nesting > 4 (`src/**`). Python: Ruff (pyflakes, pycodestyle, isort, bugbear, mccabe ≤ 12, pyupgrade, simplify) + `ruff format`, both in CI.                                                            |
| G3  | Constructor injection | Services with many collaborators take a typed `Deps` object (`ReportServiceDeps`, `SchedulerServiceDeps`, `ConversationDeps`) instead of positional parameters.                                                                                                                |
| G4  | Refactor safety       | Structural refactors are checked with a temporary golden master (every command, every eval phrase end to end, receipts, date phrases, workbook cells) recorded before and diffed after; behaviour fixes land separately with their own tests.                                  |
| G5  | OCR dependencies      | `requirements-ocr.txt` (PaddlePaddle/PaddleOCR) is installed only in the Docker image; tests inject a fake engine, so CI and local test environments stay light.                                                                                                               |

## C. Dependency/version decisions (Phase 1)

| Package            | Version     | Reason                                                                                             |
| ------------------ | ----------- | -------------------------------------------------------------------------------------------------- |
| Node.js            | 24 LTS      | Current LTS; native `fetch`, stable ESM.                                                           |
| TypeScript         | 6.0.3       | 7.x (native compiler) was released days ago; `typescript-eslint` supports `<6.1`.                  |
| Prisma             | 7.10.1      | 8.0.1 is 4 days old. Prisma 7 uses `prisma.config.ts` and the `@prisma/adapter-pg` driver adapter. |
| Express            | 5.3.0       | Async error propagation built in.                                                                  |
| Zod                | 4.6.7       | Env + AI-output validation.                                                                        |
| Pino / pino-http   | 10.4 / 11.0 | Structured JSON logs with path redaction.                                                          |
| Vitest             | 4.1.12      | 5.x is recent; 4.1 is the mature line.                                                             |
| helmet             | 8.3.1       | 9.0.0 published < 3 weeks ago.                                                                     |
| PostgreSQL         | 17          |                                                                                                    |
| BullMQ             | 5.81.6      | 6.x is a major rewrite (no bundled ioredis); 5.x is maintained (Nov 2026) and well understood.     |
| ioredis            | 5.11.1      | Version bundled/required by BullMQ 5.                                                              |
| express-rate-limit | 8.7.5       | Webhook per-IP limiter.                                                                            |
| Redis              | 7.4         | BullMQ queues (Phase 2+).                                                                          |

`npm audit` reports high-severity advisories in `effect` (ReDoS) and `mysql2`
(SQL injection under a MySQL server mode), both pulled in **only by the Prisma
CLI**. The CLI is an _optional peer_ of `@prisma/client`, so `npm ci --omit=dev`
still installs it; the runtime Docker stage therefore runs
`npm uninstall --no-save prisma` and asserts the three packages are gone
(verified: the server boots and queries through the adapter without them).
`npm audit` will keep listing them because it reads the lockfile, not the image.
The CLI still exists in the `build` stage used for `prisma migrate deploy`
(trusted input only). Upgrading to Prisma 8 removes the advisories — revisit
once 8.x has matured.
