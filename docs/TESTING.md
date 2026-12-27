# MoneyMate — Testing Strategy

## 1. Layers

| Layer       | Tool                                            | Scope                                                                         | Runs                                                |
| ----------- | ----------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------- |
| Unit        | Vitest                                          | Pure logic: calculators, parsers, normalisers, guards, formatters, middleware | every commit (`npm test`)                           |
| Integration | Vitest + real PostgreSQL/Redis (docker compose) | Repositories, DB constraints, queues, webhook → DB                            | `npm run test:integration` with `TEST_DATABASE_URL` |
| Contract    | Vitest + pytest                                 | `ReportPayload` schema shared by Node and Python; Meta webhook fixtures       | every commit                                        |
| Reporting   | pytest + openpyxl                               | Workbook structure, formulas, charts, formats, reconciliation                 | Phase 5+                                            |
| E2E         | Vitest + supertest                              | Signed webhook in → mock WhatsApp provider out, full pipeline with mock AI    | CI                                                  |
| AI eval     | Script, real model                              | Labelled message set → intent/field accuracy; regression threshold            | manual / nightly                                    |
| Property    | fast-check                                      | Random ledgers: reconciliation invariants                                     | Phase 4+                                            |

External services are replaced by **mock adapters** (`WHATSAPP_PROVIDER=mock`,
`AI_PROVIDER=mock`) — no test depends on Meta or OpenAI being reachable, and no
test fabricates a "successful" real integration.

## 2. Test matrix (spec §23)

### Transactions

create expense · create income · update · delete (soft) · undo · multiple in
one message · refund (linked/unlinked) · transfer (two legs, one-legged) ·
duplicate message (same wamid) · near-duplicate confirmation · amount
provenance rejection · future date confirmation.

### Financial calculations

daily · weekly · monthly · custom range (inclusive bounds, half-open query) ·
balance with/without opening balances · category breakdown · refund treatment ·
transfer exclusion · foreign-currency exclusion · zero-income savings rate.

### Excel

monthly · custom range · correct filtering (boundary dates, other users) · 8
sheets present & ordered · formulas present · category totals · daily rows for
every date · chart count/types · ₹ and DD-MM-YYYY number formats · empty period
· large period (50k rows, time & memory bound) · cross-user isolation ·
reconciliation failure blocks delivery.

### WhatsApp

webhook verification (good/bad token) · incoming text/interactive/audio/image ·
outbound text · document upload + send · upload failure → honest error ·
duplicate webhook · status webhook updates · 429 retry with backoff.

### Security

unknown/blocked user · cross-user access attempts at repository and DB level ·
invalid/missing signature · wrong phone_number_id · malformed JSON · oversized
body · rate limiting · secrets/PII absent from logs.

## 3. Implemented coverage

| File                                                   | Covers                                                                                                                                                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/config/environment.test.ts`                | defaults, blank values, invalid URL/TZ/currency, coercion, production guards, no secret echo                                                                                                               |
| `tests/unit/health/health.service.test.ts`             | liveness, readiness ok/degraded/unavailable, timeouts, no error leakage, draining                                                                                                                          |
| `tests/unit/shared/logger.test.ts`                     | redaction of amounts, descriptions, phone numbers, tokens, headers, bodies                                                                                                                                 |
| `tests/unit/app.test.ts`                               | health routes, 404, malformed JSON, 413, request-id handling, security headers, error handler exposure rules                                                                                               |
| `tests/unit/whatsapp/signature.test.ts`                | HMAC verification, tampering, malformed headers, token compare                                                                                                                                             |
| `tests/unit/whatsapp/webhook.schema.test.ts`           | text / button / list / template reply / audio / image / unsupported, invalid siblings, foreign phone id, statuses                                                                                          |
| `tests/unit/whatsapp/webhook.controller.test.ts`       | verify handshake (good/bad/missing token, unsafe challenge), signed/unsigned/tampered POST, fail-closed 503, 500 on ingest error, per-IP 429                                                               |
| `tests/unit/whatsapp/meta-cloud.provider.test.ts`      | Graph API URLs/headers/payloads, error → retryable mapping (429, 130429, 131056, 5xx, network vs 100, 131047, 190), missing wamid, media upload/download, size/https guards, payload limits                |
| `tests/unit/whatsapp/message-sender.test.ts`           | 24 h window, template fallback, blocked-attempt recorded, reply idempotency                                                                                                                                |
| `tests/unit/jobs/outbound.processor.test.ts`           | ACCEPTED only on wamid, retry vs permanent failure, last-attempt FAILED                                                                                                                                    |
| `tests/unit/conversation/conversation.service.test.ts` | consent gate & flow, privacy, commands, greetings, honest "coming soon", media/stale buttons/reactions                                                                                                     |
| `tests/integration/whatsapp-persistence.test.ts`       | inbound dedupe, metadata, claim semantics, ordering query, monotonic statuses, wa_id CHECK, race-safe registration, consent audit, last_inbound monotonic                                                  |
| `tests/e2e/whatsapp-flow.test.ts`                      | signed webhook → queue → worker → mock provider: registration, consent, commands, duplicates, ordering, unsigned rejection, statuses, transient retry, permanent failure, flood limiting, recovery sweeper |
| `tests/integration/database-constraints.test.ts`       | every hand-written DB invariant (positive amounts, transfer shape & legs, ownership triggers, category kind, idempotency keys, open budget uniqueness, audit append-only, deletion cascade)                |

### Phases 3-9 (implemented)

| File                                            | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/utils/*.test.ts`                    | amount parsing (k/thousand/lakh/crore/words/Indian grouping), date phrases, period parser, money formatting                                                                                                                                                                                                                                                                                                                             |
| `tests/unit/ai/rule-based.interpreter.test.ts`  | every example message in the spec (§7, §8, §9, §10, §12-§14) → intent + fields                                                                                                                                                                                                                                                                                                                                                          |
| `tests/unit/ai/openai.provider.test.ts`         | strict structured outputs, schema rejection, refusal/429/5xx/timeout mapping, tool-calling loop, transcription, vision                                                                                                                                                                                                                                                                                                                  |
| `tests/unit/finance/calculator.test.ts`         | totals, refunds, transfer exclusion, foreign currency, daily/category breakdowns, reconciliation, 200 random ledgers (property test)                                                                                                                                                                                                                                                                                                    |
| `tests/unit/finance/schedule.test.ts`           | recurrence math incl. month-end clamping, weekly/daily, catch-up cap                                                                                                                                                                                                                                                                                                                                                                    |
| `tests/unit/finance/insights-grounding.test.ts` | AI insight numeric post-check                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tests/unit/reports/report-payload.test.ts`     | Node→Python contract fixture drift, isolation refusal, naming                                                                                                                                                                                                                                                                                                                                                                           |
| `tests/integration/commands.test.ts`            | every slash command end to end: budgets, recurring pause/resume/stop, accounts, categories, history limits, reports list/resend, settings validation, notification toggles, deletion, unknown commands, period labels in sentences                                                                                                                                                                                                      |
| `tests/integration/conversation.test.ts`        | 36 end-to-end conversations on PostgreSQL: record/confirm/clarify/undo/correct/delete, transfers & refunds, queries & commands, balance honesty, budgets & alert dedupe, goals & milestones, recurring + scheduler idempotency, daily summary dedupe, voice, receipts (+dedupe), insights, report orchestration (reuse/regenerate/custom range/failure), settings, export, deletion & purge, cross-user isolation, consent, AI fallback |
| `tests/e2e/reports-live.test.ts`                | chat → real Python renderer → verified XLSX/PDF delivered; caption totals; custom range; empty period                                                                                                                                                                                                                                                                                                                                   |
| `reporting-service/tests/test_reporting.py`     | 24 tests: schema (no floats, no extra fields), reconciliation rejections, API key, 8 sheets + hidden checks, headers, chronological order, frozen panes, tables, ₹ Indian format, DD-MM-YYYY, conditional formats, formulas, category/daily totals, budgets highlight, recurring labelling, 6 charts, recalc flag, empty period, 50,000-row workbook < 60 s, PDF, formula/markup injection                                              |

## 4. Running

```bash
npm test                         # unit (+ integration auto-skipped without TEST_DATABASE_URL)

docker compose up -d postgres
docker compose exec postgres createdb -U moneymate moneymate_test
export TEST_DATABASE_URL=postgresql://moneymate:moneymate@localhost:47103/moneymate_test
export TEST_REDIS_URL=redis://localhost:47104
DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy
DATABASE_URL=$TEST_DATABASE_URL npm run db:seed
npm run test:integration          # tests/integration + tests/e2e

# live renderer (compose reporting-service on :8000)
export TEST_REPORTING_URL=http://localhost:47102
npm run test:integration

# Python service
cd reporting-service && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest -q

# Load test against the running stack (mock WhatsApp only!)
npm run load-test -- --users 200 --messages 10 --concurrency 50
```

## 5. Quality gates (CI)

`npm run typecheck && npm run lint && npm test` must pass; integration tests run
in CI with a PostgreSQL service container. Coverage target for domain services
(calculators, parsers, guards): ≥ 90 % lines.

## 6. AI evaluation

`tests/eval/interpretation-cases.json` holds 93 labelled messages (incl. 8 end-of-day lists) (spec
examples, Indian number formats, Hinglish, clarification and confirmation
cases, reports, budgets, goals, recurring, edits, insights, prompt injection).
`npm run eval:ai` scores intent and every field the backend relies on, after the
same deterministic post-processing the handlers apply (amount provenance,
date re-resolution, period parsing).

| Provider                                                | Intent                 | Fields | Fully correct | Hallucinated amounts |
| ------------------------------------------------------- | ---------------------- | ------ | ------------- | -------------------- |
| Rules engine (production default, CI gate at 100 %)     | 100 %                  | 100 %  | 93/93         | 0                    |
| OpenAI (optional; `AI_PROVIDER=openai npm run eval:ai`) | not evaluated (no key) |        |               |                      |

The first baseline run (96.5 % intent) found six interpreter bugs - comma-grouped
amounts, durations and account numbers read as amounts, "client paid" as an
expense, Hinglish - all fixed and covered by unit tests.

## 6b. Pending live verification (needs credentials)

| Item                                                                | How                                                                                                                                                                                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Meta Cloud API send/receive, media upload/download, status webhooks | README → "Live test with a real number"                                                                                                                                                                            |
| OpenAI interpretation quality                                       | Run the interpreter cases in `tests/unit/ai/rule-based.interpreter.test.ts` through `OpenAiProvider` with `AI_PROVIDER=openai`; target ≥ 95 % intent accuracy, 100 % amount provenance (enforced by guards anyway) |
| Speech-to-text / receipt vision                                     | Send 10 real voice notes and 10 real bills; confirm every result is shown for confirmation before recording                                                                                                        |
| WhatsApp templates                                                  | Approve the templates in ARCHITECTURE §5.5; trigger a daily summary for a user outside the 24 h window                                                                                                             |

## 7. Latest results (27-12-2026)

- Node: 387 tests (unit + integration + E2E; 3 live-renderer tests opt-in) - all passing; 85 % line coverage
  (`npx vitest run --coverage` with the test database).
- Python: 81 tests (reports + OCR parsers/endpoint) - all passing; Ruff lint/format clean (`npm run lint:reporting`).
- AI eval: 96/96 cases, 100 % intent and field accuracy.
- Load: 2,000 messages / 200 users / concurrency 50 → webhook ack p50 36 ms, p99 62 ms; all processed in 12.3 s with one worker; 0 failures; 0 duplicate transactions.
