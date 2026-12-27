# MoneyMate — Development Milestone Plan

Each phase ends with: completed functionality, changed files, test results,
known issues — then **waits for approval** before the next phase starts.

| Phase | Theme                                       | Status                                                          |
| ----- | ------------------------------------------- | --------------------------------------------------------------- |
| 0     | Architecture & design docs                  | ✅ Done (26-12-2026)                                            |
| 1     | Foundation                                  | ✅ Done (26-12-2026)                                            |
| 2     | WhatsApp integration                        | ✅ Done (27-12-2026) — live Meta test pending                   |
| 3     | Transaction engine                          | ✅ Done (27-12-2026) — rules engine by default; OpenAI optional |
| 4     | Financial queries & commands                | ✅ Done (27-12-2026)                                            |
| 5     | Excel & PDF reports                         | ✅ Done (27-12-2026)                                            |
| 6     | Budgets, recurring, scheduled notifications | ✅ Done (27-12-2026) — templates need approval                  |
| 7     | Savings goals & AI insights                 | ✅ Done (27-12-2026)                                            |
| 8     | Voice & receipts                            | ✅ Built, off by default (needs OpenAI)                         |
| 9     | Production readiness                        | ✅ Done (27-12-2026)                                            |

"Pending" items need external credentials or approvals that were not
available during development; everything else is implemented and tested
(see [TESTING.md](TESTING.md)).

----- | ------------------------------------------- | --------------------------- |
| 0 | Architecture & design docs | ✅ Done (26-12-2026) |
| 1 | Foundation | ✅ Done (26-12-2026) |
| 2 | WhatsApp integration | ✅ Done — awaiting approval |
| 3 | Transaction engine (AI) | ⏳ Next |
| 4 | Financial queries & commands | |
| 5 | Excel & PDF reports | |
| 6 | Budgets, recurring, scheduled notifications | |
| 7 | Savings goals & AI insights | |
| 8 | Voice & receipts | |
| 9 | Production readiness | |

---

## Phase 1 — Foundation ✅

- TypeScript (strict) + Express 5 + ESM project, lint/format/test tooling.
- Zod-validated environment; production refuses mock providers / missing secrets.
- Pino logger with financial/PII redaction.
- Prisma 7 schema for all entities + init migration with CHECKs, partial
  unique indexes, ownership & audit triggers; idempotent category seed.
- Health: `/health/live`, `/health/ready`, `/health`.
- Error handling, request ids, security headers, body limits.
- Graceful shutdown (drain, close DB, forced-exit timeout).
- Dockerfile (multi-stage, non-root), docker-compose (postgres, redis, migrate,
  backend), production overlay with Caddy HTTPS.

**Exit criteria:** unit tests green; `docker compose up` → `/health/ready` 200;
DB integration tests green against the migrated database.

## Phase 2 — WhatsApp integration ✅ (real-number test pending credentials)

- `WhatsAppProvider` interface; Meta Cloud + mock implementations.
- `GET/POST /webhooks/whatsapp`; HMAC signature middleware; payload schemas.
- `whatsapp_messages` persistence, dedupe, status-webhook tracking.
- BullMQ queues (`inbound`, `outbound`), per-user ordering, retry/backoff,
  send-rate token bucket; worker entrypoint.
- User auto-registration, consent flow, `/help`, echo of unsupported types.
- 24 h-window tracking and template routing skeleton.
- **Manual test with a real Meta test number** — ⚠️ not yet done: needs
  credentials + a public HTTPS URL. Procedure in README → _WhatsApp setup_.
- Tests: verification, signatures (valid/invalid/missing), duplicates,
  malformed payloads, outbound retry, rate limiting.

## Phase 3 — Transaction engine ✅

- `AiProvider` (OpenAI structured outputs) + deterministic mock extractor.
- Zod contracts, prompt v1, guards (amount provenance, dates, categories,
  duplicates, confidence).
- Amount normaliser (k / thousand / lakh / crore / Indian grouping).
- Conversation state: clarifications and confirmations with buttons.
- Create / update / delete / undo / change date & category; transfers (2 legs),
  refunds; audit logging; multi-transaction messages.
- Tests: all transaction cases from TESTING.md §2 (49 interpreter cases from the
  spec's own examples). ⚠️ An evaluation run against the real OpenAI model is
  pending an API key (TESTING.md §6).

## Phase 4 — Financial queries ✅

- Report calculator (pure), period parser, balance service.
- Commands `/balance /today /week /month /income /expenses /history
/categories`, NL queries (top expense, compare months, last N).
- Property-based calculation tests.

## Phase 5 — Excel & PDF ✅

- Python reporting service (FastAPI, openpyxl, ReportLab), Dockerfile, API key.
- `ReportPayload` v1 builder + reconciliation; 8-sheet workbook; charts;
  formatting; PDF.
- Upload & document delivery, report history, staleness, file expiry.
- Tests: workbook structure, formulas, charts, formats, empty/large periods,
  cross-user isolation, delivery failure.

## Phase 6 — Budgets, recurring, notifications ✅

- Budgets CRUD + utilisation + threshold alerts (NotificationLog).
- Recurring schedules, occurrence engine, REMIND/AUTO, pause/resume.
- Scheduler (single leader), daily & monthly summaries, templates.
- Tests: idempotent re-runs, month-end anchors, DST-free TZ handling.

## Phase 7 — Savings & insights ✅

- Goals, contributions, milestones.
- Insight tools + grounded explanation + numeric post-check.

## Phase 8 — Voice & receipts ✅

- Media download, transcription, receipt vision extraction, sha256 dedupe,
  confirmation flows.

## Phase 9 — Production readiness ✅

- Load test (`npm run load-test`: 2,000 msgs / 200 users, p99 ack 62 ms, 0 failures,
  0 duplicates), security review ([SECURITY.md](SECURITY.md), 6 findings fixed),
  backups (`deploy/backup.sh`, verified restore listing), CI (GitHub Actions),
  retention jobs, data export & deletion end-to-end, README/runbook.

## Go-live checklist

1. `cp .env.example .env`; fill Meta + OpenAI credentials, strong DB, app-role and reporting passwords, domain.
2. `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`
3. `npm run whatsapp:templates -- --create` → wait for approval.
4. (Only if you enable OpenAI) `AI_PROVIDER=openai npm run eval:ai -- --min-intent 0.95`.
5. `npm run preflight -- --public-url https://<domain>` → all green.
6. Meta App Dashboard → Webhook → Verify and save; subscribe to `messages`.
7. Send "hi" from a test phone; walk through README "Live test" expectations.
8. Schedule `deploy/backup.sh`; copy backups off-host.

## Dependencies / external setup required from the product owner

| Needed by | Item                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 2   | Meta developer app, WhatsApp Business Account, test phone number, permanent system-user access token, app secret; public HTTPS URL (or tunnel) for the webhook. |
| Phase 3   | OpenAI API key + chosen model (must support structured outputs, tool calling, vision).                                                                          |
| Phase 6   | Approved message templates (ARCHITECTURE §5.5).                                                                                                                 |
| Phase 9   | Domain name, VM (Azure/AWS), backup target, privacy policy text.                                                                                                |
