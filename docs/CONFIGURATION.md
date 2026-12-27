# MoneyMate — Environment Configuration

All variables are declared and validated in
[`src/config/environment.ts`](../src/config/environment.ts). The process exits
at startup with a list of offending variable **names** (never values) if
validation fails. Template: [`.env.example`](../.env.example).

| Variable                        | Required           | Default                      | Notes                                                                                                                                        |
| ------------------------------- | ------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                      | no                 | `development`                | `development` \| `test` \| `production`                                                                                                      |
| `PORT`                          | no                 | `9000`                       | HTTP port inside the container                                                                                                               |
| `LOG_LEVEL`                     | no                 | `info`                       | pino level; `silent` for tests                                                                                                               |
| `TRUST_PROXY_HOPS`              | no                 | `0`                          | `1` behind Caddy/nginx/ALB (correct client IP for rate limiting)                                                                             |
| `SHUTDOWN_TIMEOUT_MS`           | no                 | `15000`                      | Forced exit after this during graceful shutdown                                                                                              |
| `DATABASE_URL`                  | **yes**            | —                            | `postgresql://user:pass@host:5432/db`                                                                                                        |
| `DATABASE_POOL_MAX`             | no                 | `10`                         | pg pool size per process                                                                                                                     |
| `TEST_DATABASE_URL`             | tests              | —                            | Separate DB for integration tests                                                                                                            |
| `REDIS_URL`                     | no                 | `redis://localhost:6379`     | BullMQ queues, per-user locks, rate limits                                                                                                   |
| `TEST_REDIS_URL`                | tests              | —                            | Enables E2E tests (`npm run test:integration`)                                                                                               |
| `QUEUE_PREFIX`                  | no                 | `moneymate`                  | Redis key prefix; lets environments share one Redis                                                                                          |
| `WORKER_CONCURRENCY`            | no                 | `10`                         | Jobs processed in parallel per worker process                                                                                                |
| `WORKER_HEALTH_PORT`            | no                 | `9001`                       | Worker's internal `/health/*` port (not published)                                                                                           |
| `USER_RATE_LIMIT_PER_MINUTE`    | no                 | `30`                         | Inbound messages per user per minute                                                                                                         |
| `WEBHOOK_RATE_LIMIT_PER_MINUTE` | no                 | `1200`                       | Per-IP limit on the public webhook (before HMAC check)                                                                                       |
| `WHATSAPP_PROVIDER`             | no                 | `mock`                       | `meta` in production (mock is rejected)                                                                                                      |
| `WHATSAPP_ACCESS_TOKEN`         | prod (meta)        | —                            | System-user permanent token                                                                                                                  |
| `WHATSAPP_PHONE_NUMBER_ID`      | prod (meta)        | —                            | Sender phone-number id                                                                                                                       |
| `WHATSAPP_BUSINESS_ACCOUNT_ID`  | no                 | —                            | WABA id (templates management)                                                                                                               |
| `WHATSAPP_VERIFY_TOKEN`         | prod (meta)        | —                            | Random string you also enter in the Meta webhook config                                                                                      |
| `WHATSAPP_APP_SECRET`           | prod (meta)        | —                            | Used for `X-Hub-Signature-256` HMAC                                                                                                          |
| `WHATSAPP_API_VERSION`          | no                 | `v23.0`                      | Graph API version — check Meta's current version before go-live                                                                              |
| `WHATSAPP_GRAPH_BASE_URL`       | no                 | `https://graph.facebook.com` | Overridable for tests                                                                                                                        |
| `WHATSAPP_MAX_SENDS_PER_SECOND` | no                 | `20`                         | Global outbound cap across all workers                                                                                                       |
| `WHATSAPP_HTTP_TIMEOUT_MS`      | no                 | `15000`                      | Graph API request timeout                                                                                                                    |
| `WHATSAPP_MOCK_OUTBOX_FILE`     | no                 | —                            | Mock provider: append replies as JSON lines (dev inspection)                                                                                 |
| `AI_PROVIDER`                   | no                 | `rules`                      | `rules` = built-in engine, no external AI (default, production-ready); `openai` = optional, adds voice notes & receipts; `mock` = tests only |
| `OPENAI_API_KEY`                | only with `openai` | —                            |                                                                                                                                              |
| `OPENAI_MODEL`                  | only with `openai` | —                            | Must support structured outputs + tools + vision                                                                                             |
| `OPENAI_TRANSCRIPTION_MODEL`    | Phase 8            | —                            | Speech-to-text model                                                                                                                         |
| `OPENAI_BASE_URL`               | no                 | `https://api.openai.com/v1`  | Override for proxies / Azure OpenAI-compatible gateways                                                                                      |
| `OPENAI_TIMEOUT_MS`             | no                 | `20000`                      | Per-request timeout; on failure the rule-based fallback is used                                                                              |
| `MAX_MEDIA_BYTES`               | no                 | `16777216`                   | Largest voice note / receipt image downloaded                                                                                                |
| `APP_TIMEZONE`                  | no                 | `Asia/Kolkata`               | Default for new users (IANA, validated)                                                                                                      |
| `DEFAULT_CURRENCY`              | no                 | `INR`                        | Default for new users (ISO 4217)                                                                                                             |
| `REPORTING_SERVICE_URL`         | Phase 5            | —                            | e.g. `http://reporting-service:8000` (internal network)                                                                                      |
| `REPORTING_SERVICE_API_KEY`     | Phase 5            | —                            | Shared secret, ≥ 32 random bytes                                                                                                             |
| `REPORT_STORAGE_DIR`            | no                 | `./storage/reports`          | Mounted volume in Docker                                                                                                                     |
| `REPORT_RETENTION_HOURS`        | no                 | `72`                         | Report file expiry                                                                                                                           |
| `ENABLE_SCHEDULER`              | no                 | `false`                      | Run cron jobs in this process (exactly one instance)                                                                                         |
| `POSTGRES_USER/PASSWORD/DB`     | compose            | `moneymate`                  | Postgres container credentials — **change in production**                                                                                    |
| `MONEYMATE_DOMAIN`              | prod compose       | —                            | Public hostname for Caddy TLS                                                                                                                |

## Secrets handling

- `.env` is git-ignored; only `.env.example` (no values) is committed.
- Production: store secrets in the VM's secret store (Azure Key Vault / AWS SSM
  Parameter Store) and render `.env` at deploy time with `chmod 600`.
- Rotate `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`,
  `REPORTING_SERVICE_API_KEY` and DB password at least every 90 days.
- The webhook **always** requires a valid `X-Hub-Signature-256`, also in mock
  mode; without `WHATSAPP_APP_SECRET` it answers 503 (fails closed).
  `.env.example` ships `dev-only-…` values for local simulation; production
  refuses to start with them.
- Secrets are redacted from logs by path (`src/shared/utils/logger.ts`) and are
  never included in error responses.
