# MoneyMate — Security Review (Phase 9)

Scope: Node API + worker, Python reporting service, PostgreSQL, Redis, Docker
deployment. Reviewed against OWASP ASVS 4 Level 1 and the spec's §21 list.
Status as of 27-12-2026.

## 1. Threat model (summary)

| Asset                         | Threat                                                          | Primary controls                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users' financial records      | Cross-user access, leakage via logs/reports                     | `userId`-scoped repositories; DB ownership triggers; report isolation check (Node + Python); log redaction + Prisma-error withholding                                                                                                                                                                             |
| Webhook endpoint              | Forged events, floods, replay                                   | HMAC-SHA256 over raw body (timing-safe), fail-closed without secret, phone-number-id check, per-IP limiter on rejected requests, `wa_message_id` dedupe                                                                                                                                                           |
| WhatsApp / OpenAI credentials | Leakage                                                         | Env-only, validated at boot, redacted from logs, never in error responses; production refuses `dev-only` values                                                                                                                                                                                                   |
| Report files                  | Exposure, path traversal                                        | Random keys, 0600 files in 0700 dirs, strict key regex + root check, no HTTP serving, 72 h expiry                                                                                                                                                                                                                 |
| Reporting service             | Abuse from inside network                                       | Internal only (no published port in prod), ≥ 24-char API key compared in constant time, 25 MB body cap, docs/OpenAPI disabled                                                                                                                                                                                     |
| AI layer                      | Prompt injection, hallucinated numbers, data leaving the server | Default `AI_PROVIDER=rules` uses no external model: messages never leave your servers. If OpenAI is enabled its output is data only: Zod schema + guards (amount provenance, date re-resolution, category resolution); AI never touches SQL; insight answers rejected unless every number appears in tool results |
| Workbooks / PDFs              | Formula / markup injection from user text                       | `safe_text()` neutralises `= + - @` prefixes; ReportLab paragraphs escape user strings                                                                                                                                                                                                                            |
| Media download                | SSRF via URL in Graph response                                  | HTTPS + Meta CDN host allow-list, size cap (`MAX_MEDIA_BYTES`)                                                                                                                                                                                                                                                    |
| Availability                  | Message floods, AI cost abuse                                   | Per-user rate limit (30/min default), queue backpressure, AI bypass for commands/buttons                                                                                                                                                                                                                          |

## 2. Control checklist

| Control (spec §21)                  | Implementation                                                                                   | Verified by                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Webhook signature validation        | `middleware/webhook-verification.ts`, `whatsapp/signature.ts`                                    | unit + E2E (unsigned, tampered, wrong secret, missing secret) |
| Secure API credentials / env config | `config/environment.ts` (Zod; prod guards)                                                       | `environment.test.ts`                                         |
| Input validation                    | Zod for env, webhooks, AI output, reporting payload (pydantic, `extra=forbid`, no floats)        | unit + pytest                                                 |
| Rate limiting                       | `middleware/rate-limiter.ts` (rejected requests only), `user-rate-limiter.ts`                    | unit + E2E flood test + load test                             |
| Secure file storage                 | `reports/file-store.ts`                                                                          | conversation tests                                            |
| User authorization / isolation      | Repos scoped by `userId`; DB triggers; crafted-button test; report `ownedIds` check              | `database-constraints.test.ts`, `conversation.test.ts`        |
| Audit logging                       | `audit_logs` append-only (UPDATE blocked by trigger) for all mutations                           | DB + conversation tests                                       |
| Duplicate message protection        | Unique `wa_message_id`, claim semantics, idempotent replies, `(source_message_id, source_index)` | E2E + load test (0 duplicates in 2,000 msgs)                  |
| Error handling                      | Generic 5xx bodies; user-safe messages only for `expose` errors                                  | `app.test.ts`                                                 |
| Account deletion                    | `/delete` → 7-day grace → hard delete (cascade incl. audit, files, messages)                     | conversation test                                             |
| Financial data export               | `/export` JSON document (+ full-history workbook)                                                | conversation test                                             |
| No financial data in logs           | Path-based redaction + Prisma message withholding + request logs without bodies/query strings    | `logger.test.ts`, manual log grep in Docker                   |
| No AI-generated SQL                 | AI returns typed JSON; only Prisma calls written by us execute                                   | design + code review                                          |
| Short-lived download URLs           | Not used: files are delivered only as WhatsApp media                                             | design                                                        |

## 3. Findings fixed during the review

| #   | Finding                                                                                                                                | Fix                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| S1  | Per-IP webhook limiter counted valid Meta deliveries → would throttle real traffic at scale (found by load test: 429 at 2,400 req/min) | Count only rejected requests (`skipSuccessfulRequests`)  |
| S2  | User descriptions starting with `=` would become live Excel formulas                                                                   | `safe_text()` on every user-derived cell; test           |
| S3  | ReportLab parses markup in paragraphs (link injection via descriptions in observations)                                                | `xml.sax.saxutils.escape`; test asserts no `/URI` in PDF |
| S4  | Media URL only checked for HTTPS                                                                                                       | Meta CDN host allow-list; test with `169.254.169.254`    |
| S5  | Prisma error messages can contain query values and would be logged                                                                     | `serializeError` withholds Prisma messages; test         |
| S6  | `NOT { transferDirection: 'IN' }` silently dropped all non-transfers (SQL NULL logic) — correctness, found by tests                    | Explicit `OR [null, OUT]`                                |

## 4. Residual risks & recommendations

1. **Meta credentials untested live.** The Graph API integration is covered by contract tests with faked HTTP only; run the live checklist in README before launch.
2. **OpenAI (optional) untested live.** Not needed by default. If enabled, run `AI_PROVIDER=openai npm run eval:ai` first.
3. ~~**DB role.**~~ **Resolved:** the API and worker connect as `moneymate_app` (`prisma/app-role.ts`): data access only, no DDL, no `UPDATE/DELETE/TRUNCATE` on `audit_logs`, no access to `_prisma_migrations`. Only the `migrate` service uses the owner. Verified by `tests/integration/app-role.test.ts` and in the running stack.
4. **Encryption at rest.** Use an encrypted managed disk (Azure/AWS default) for the VM volume and backups; consider column-level encryption for `text_content`.
5. **Message templates** must be approved before proactive notifications work outside the 24 h window; until then they are recorded as `SKIPPED`/`FAILED`, never sent in violation.
6. **Dependency advisories** in the Prisma CLI (`effect`, `mysql2`) exist only in the build stage; upgrade to Prisma 8 when mature.
7. **Single-region, single-VM**: no HA. Backups (`deploy/backup.sh`) must be copied off-host.
8. **Legal**: privacy notice text and retention periods need review under India's DPDP Act 2023.
