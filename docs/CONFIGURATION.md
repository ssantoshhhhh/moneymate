# MoneyMate — Environment Configuration

All variables are declared and validated in
[`src/config/environment.ts`](../src/config/environment.ts). The process exits
at startup with a list of offending variable **names** (never values) if
validation fails. Template: [`.env.example`](../.env.example).

| Variable                        | Required           | Default                      | Notes                                                                                                                                                                                                                                                        |
| ------------------------------- | ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                      | no                 | `development`                | `development` \| `test` \| `production`                                                                                                                                                                                                                      |
| `PORT`                          | no                 | `47100`                      | HTTP port of the API (compose pins 9000 inside the container and publishes it on `HOST_PORT`)                                                                                                                                                                |
| `LOG_LEVEL`                     | no                 | `info`                       | pino level; `silent` for tests                                                                                                                                                                                                                               |
| `TRUST_PROXY_HOPS`              | no                 | `0`                          | `1` behind Caddy/nginx/ALB (correct client IP for rate limiting)                                                                                                                                                                                             |
| `SHUTDOWN_TIMEOUT_MS`           | no                 | `15000`                      | Forced exit after this during graceful shutdown                                                                                                                                                                                                              |
| `DATABASE_URL`                  | **yes**            | —                            | `postgresql://user:pass@host:5432/db`                                                                                                                                                                                                                        |
| `DATABASE_POOL_MAX`             | no                 | `10`                         | pg pool size per process                                                                                                                                                                                                                                     |
| `TEST_DATABASE_URL`             | tests              | —                            | Separate DB for integration tests                                                                                                                                                                                                                            |
| `REDIS_URL`                     | no                 | `redis://localhost:47104`    | BullMQ queues, per-user locks, rate limits                                                                                                                                                                                                                   |
| `TEST_REDIS_URL`                | tests              | —                            | Enables E2E tests (`npm run test:integration`)                                                                                                                                                                                                               |
| `QUEUE_PREFIX`                  | no                 | `moneymate`                  | Redis key prefix; lets environments share one Redis                                                                                                                                                                                                          |
| `WORKER_CONCURRENCY`            | no                 | `10`                         | Jobs processed in parallel per worker process                                                                                                                                                                                                                |
| `WORKER_HEALTH_PORT`            | no                 | `47101`                      | Worker's `/health/*` port for `npm run dev:worker` (compose pins 9001 inside the container, not published)                                                                                                                                                   |
| `USER_RATE_LIMIT_PER_MINUTE`    | no                 | `30`                         | Inbound messages per user per minute                                                                                                                                                                                                                         |
| `WEBHOOK_RATE_LIMIT_PER_MINUTE` | no                 | `1200`                       | Per-IP limit on the public webhook (before HMAC check)                                                                                                                                                                                                       |
| `WHATSAPP_PROVIDER`             | no                 | `mock`                       | `meta` in production (mock is rejected)                                                                                                                                                                                                                      |
| `WHATSAPP_ACCESS_TOKEN`         | prod (meta)        | —                            | System-user permanent token                                                                                                                                                                                                                                  |
| `WHATSAPP_PHONE_NUMBER_ID`      | prod (meta)        | —                            | Sender phone-number id                                                                                                                                                                                                                                       |
| `WHATSAPP_BUSINESS_ACCOUNT_ID`  | no                 | —                            | WABA id (templates management)                                                                                                                                                                                                                               |
| `WHATSAPP_VERIFY_TOKEN`         | prod (meta)        | —                            | Random string you also enter in the Meta webhook config                                                                                                                                                                                                      |
| `WHATSAPP_APP_SECRET`           | prod (meta)        | —                            | Used for `X-Hub-Signature-256` HMAC                                                                                                                                                                                                                          |
| `WHATSAPP_API_VERSION`          | no                 | `v23.0`                      | Graph API version — check Meta's current version before go-live                                                                                                                                                                                              |
| `WHATSAPP_GRAPH_BASE_URL`       | no                 | `https://graph.facebook.com` | Overridable for tests                                                                                                                                                                                                                                        |
| `WHATSAPP_MAX_SENDS_PER_SECOND` | no                 | `20`                         | Global outbound cap across all workers                                                                                                                                                                                                                       |
| `WHATSAPP_HTTP_TIMEOUT_MS`      | no                 | `15000`                      | Graph API request timeout                                                                                                                                                                                                                                    |
| `WHATSAPP_MOCK_OUTBOX_FILE`     | no                 | —                            | Mock provider: append replies as JSON lines (dev inspection)                                                                                                                                                                                                 |
| `AI_PROVIDER`                   | no                 | `rules`                      | `rules` = built-in engine, no external AI (default, production-ready); with the reporting service configured it also reads receipt photos / UPI screenshots via local OCR; `openai` = optional, adds voice notes & model-based receipts; `mock` = tests only |
| `OPENAI_API_KEY`                | only with `openai` | —                            |                                                                                                                                                                                                                                                              |
| `OPENAI_MODEL`                  | only with `openai` | —                            | Must support structured outputs + tools + vision                                                                                                                                                                                                             |
| `OPENAI_TRANSCRIPTION_MODEL`    | Phase 8            | —                            | Speech-to-text model                                                                                                                                                                                                                                         |
| `OPENAI_BASE_URL`               | no                 | `https://api.openai.com/v1`  | Override for proxies / Azure OpenAI-compatible gateways                                                                                                                                                                                                      |
| `OPENAI_TIMEOUT_MS`             | no                 | `20000`                      | Per-request timeout; on failure the rule-based fallback is used                                                                                                                                                                                              |
| `MAX_MEDIA_BYTES`               | no                 | `16777216`                   | Largest voice note / receipt image downloaded                                                                                                                                                                                                                |
| `APP_TIMEZONE`                  | no                 | `Asia/Kolkata`               | Default for new users (IANA, validated)                                                                                                                                                                                                                      |
| `DEFAULT_CURRENCY`              | no                 | `INR`                        | Default for new users (ISO 4217)                                                                                                                                                                                                                             |
| `REPORTING_SERVICE_URL`         | Phase 5            | —                            | e.g. `http://reporting-service:8000` (internal network)                                                                                                                                                                                                      |
| `REPORTING_SERVICE_API_KEY`     | Phase 5            | —                            | Shared secret, ≥ 32 random bytes                                                                                                                                                                                                                             |
| `REPORT_STORAGE_DIR`            | no                 | `./storage/reports`          | Mounted volume in Docker                                                                                                                                                                                                                                     |
| `REPORT_RETENTION_HOURS`        | no                 | `72`                         | Report file expiry                                                                                                                                                                                                                                           |
| `ENABLE_SCHEDULER`              | no                 | `false`                      | Run cron jobs in this process (exactly one instance)                                                                                                                                                                                                         |
| `ADMIN_PASSWORD`                | no                 | —                            | Enables the read-only admin portal (≥ 12 chars). Off when empty                                                                                                                                                                                              |
| `ADMIN_PORT`                    | no                 | `47105`                      | Admin portal port — must differ from `PORT` (compose pins 9002 inside the container and publishes it on `ADMIN_HOST_PORT`)                                                                                                                                   |
| `ADMIN_HOST`                    | no                 | `127.0.0.1`                  | Interface the admin portal binds to (compose sets `0.0.0.0` inside the container)                                                                                                                                                                            |
| `ADMIN_SESSION_HOURS`           | no                 | `12`                         | Admin sign-in lifetime                                                                                                                                                                                                                                       |
| `POSTGRES_USER/PASSWORD/DB`     | compose            | `moneymate`                  | Postgres container credentials — **change in production**                                                                                                                                                                                                    |
| `MONEYMATE_DOMAIN`              | prod compose       | —                            | Public hostname for Caddy TLS                                                                                                                                                                                                                                |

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

## Host ports (docker compose on your Mac)

Everything is published on `127.0.0.1` only, in a range other projects are unlikely to use:

| Port    | Service                                   | Variable             |
| ------- | ----------------------------------------- | -------------------- |
| `47100` | API / WhatsApp webhook                    | `HOST_PORT`          |
| `47101` | Worker health (`npm run dev:worker` only) | `WORKER_HEALTH_PORT` |
| `47102` | Reporting service                         | `REPORTING_PORT`     |
| `47103` | PostgreSQL                                | `POSTGRES_PORT`      |
| `47104` | Redis                                     | `REDIS_PORT`         |
| `47105` | Admin portal (when `ADMIN_PASSWORD` set)  | `ADMIN_HOST_PORT`    |

Inside the compose network the services keep their standard ports (`postgres:5432`, `redis:6379`,
`reporting-service:8000`, API `9000`). The public tunnel must point at `http://localhost:47100`.

## Admin portal

A read-only web console over all MoneyMate data: dashboard (this month's income / expenses, 30-day
chart, top categories, latest activity), users with per-user detail, transactions (filters + CSV
export), WhatsApp messages, accounts, categories, budgets, recurring schedules, savings goals,
reports, notifications, open conversations, the audit log and a system page (dependency health,
BullMQ queue counts, table sizes).

Set `ADMIN_PASSWORD` in `.env` (e.g. `openssl rand -base64 18`), restart the backend
(`docker compose up -d backend`), then open <http://127.0.0.1:47105>.

- It runs inside the API process but on its **own port**. The tunnel only forwards 47100, so the
  portal is never reachable from the internet; compose publishes it on `127.0.0.1` only and the
  production overlay does not publish it at all (use `ssh -L 47105:localhost:47105` if needed).
- Sign-in sets an HttpOnly, SameSite=Strict cookie signed with a per-process key: a backend restart
  signs you out. Failed sign-ins are limited to 10 per 15 minutes per IP.
- Nothing in the portal writes to the database.

## Start / stop scripts

`scripts/start.sh` (`npm run up`) starts Docker Desktop if needed, runs `docker compose up -d`
(`--build` rebuilds images), waits until all five containers are healthy, starts the public tunnel
to port 47100 (reused if it is still healthy), points Meta's webhook at the tunnel URL
(Meta verifies it with `WHATSAPP_VERIFY_TOKEN`), and sends a WhatsApp message to `NOTIFY_WA_ID`.
Any failure sends a "failed to start" alert instead. Runtime state lives in `.run/` (tunnel pid,
URL, `tunnel.log`). `scripts/stop.sh` (`npm run down`) stops the tunnel and the containers; data is kept.

| Variable          | Meaning                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `NOTIFY_WA_ID`    | Your WhatsApp number (digits with country code) - receives the start / failure alerts           |
| `NOTIFY_TEMPLATE` | Approved template used when you have not messaged the bot in 24 h (default `service_restarted`) |

**Tunnel.** With `NGROK_AUTHTOKEN` and `NGROK_DOMAIN` set (free ngrok account: dashboard.ngrok.com ->
"Your Authtoken" and "Domains"), the script runs `ngrok http --url https://$NGROK_DOMAIN`. The URL
never changes, so Meta's webhook stays registered. The free plan allows one ngrok agent at a time.
Without `NGROK_DOMAIN` it falls back to a cloudflared quick tunnel: a new random URL on every start,
no uptime guarantee, and Cloudflare may rate-limit new tunnels (HTTP 429) after a few restarts.

WhatsApp allows free-form text only within 24 hours of your last message to the bot; outside that the
alert needs the `service_restarted` template to be approved (`npm run whatsapp:templates -- --create`).

## Reporting service: local OCR

Set in `reporting-service/Dockerfile`. Override them only if you change the baked-in models.

| Variable                                | Default                  | Notes                                                                |
| --------------------------------------- | ------------------------ | -------------------------------------------------------------------- |
| `OCR_DET_MODEL`                         | `PP-OCRv5_mobile_det`    | Text detection model (downloaded at build time)                      |
| `OCR_REC_MODEL`                         | `en_PP-OCRv5_mobile_rec` | Text recognition model (downloaded at build time)                    |
| `OCR_CPU_THREADS`                       | `2`                      | Per uvicorn worker                                                   |
| `PADDLE_PDX_CACHE_HOME`                 | `/srv/models`            | Where the models live; loaded from here, never downloaded at runtime |
| `PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK` | `True`                   | No network check at start-up                                         |

The Node side reuses `REPORTING_SERVICE_URL` / `REPORTING_SERVICE_API_KEY`. The OCR call timeout is `min(REPORTING_TIMEOUT_MS, 60 s)`, so it ends inside the 90 s per-user processing lock. The service rejects images over 16 MB (413) and anything that is not a JPEG/PNG/WEBP (422).
