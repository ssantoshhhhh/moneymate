#!/usr/bin/env bash
# Start the whole MoneyMate stack on this Mac and tell the owner on WhatsApp.
#
#   scripts/start.sh            start (or repair) everything
#   scripts/start.sh --build    rebuild the Docker images first (after code changes)
#
# Steps: Docker Desktop -> docker compose (API, worker, Postgres, Redis, reporting)
# -> wait until healthy -> public HTTPS tunnel (cloudflared) -> point Meta's
# webhook at it -> WhatsApp message to NOTIFY_WA_ID with the result.
# Any failure also sends a WhatsApp alert (outbound messages need no tunnel).
#
# Safe to run again at any time: a healthy tunnel is reused, everything else is
# idempotent. Secrets are read from .env and never printed.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN_DIR="$ROOT/.run"
TUNNEL_PID="$RUN_DIR/cloudflared.pid"
TUNNEL_URL="$RUN_DIR/tunnel-url"
TUNNEL_LOG="$RUN_DIR/cloudflared.log"
BUILD=""
[[ "${1:-}" == "--build" ]] && BUILD="--build"

cd "$ROOT"
mkdir -p "$RUN_DIR"

# ------------------------------------------------------------------ helpers
STEP="starting"
say() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

# Prints a JSON field: echo "$json" | json_get data.app_id
json_get() {
  node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      try { let v = JSON.parse(s); for (const k of process.argv[1].split(".")) v = v?.[k];
            process.stdout.write(v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)); }
      catch { process.stdout.write(""); }
    });' "$1"
}

# Wait until "$@" succeeds, for at most $1 seconds of wall-clock time.
wait_for() {
  local deadline=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do
    [[ $SECONDS -ge $deadline ]] && return 1
    sleep 2 || true
  done
}

[[ -f .env ]] || die ".env not found in $ROOT"
set -a; # shellcheck disable=SC1091
. ./.env; set +a
HOST_PORT="${HOST_PORT:-47100}"
GRAPH="${WHATSAPP_GRAPH_BASE_URL:-https://graph.facebook.com}/${WHATSAPP_API_VERSION:-v23.0}"

graph_get() { curl -s -G "$GRAPH/$1" --data-urlencode "access_token=$2" "${@:3}"; }

# WhatsApp message to the owner: free-form text inside the 24 h window, else the
# approved template (WhatsApp refuses free-form text outside the window).
notify() {
  local text=$1 status=$2
  if [[ -z "${NOTIFY_WA_ID:-}" || -z "${WHATSAPP_ACCESS_TOKEN:-}" || -z "${WHATSAPP_PHONE_NUMBER_ID:-}" ]]; then
    warn "no WhatsApp alert (NOTIFY_WA_ID / WhatsApp credentials not set in .env)"; return 0
  fi
  local payload res err
  payload=$(TO="$NOTIFY_WA_ID" BODY="$text" node -e '
    process.stdout.write(JSON.stringify({ messaging_product: "whatsapp", to: process.env.TO, type: "text",
      text: { body: process.env.BODY, preview_url: false } }))')
  res=$(curl -s -X POST "$GRAPH/$WHATSAPP_PHONE_NUMBER_ID/messages" \
    -H "Authorization: Bearer $WHATSAPP_ACCESS_TOKEN" -H "Content-Type: application/json" -d "$payload")
  if [[ -n "$(echo "$res" | json_get messages.0.id)" ]]; then ok "WhatsApp alert sent (…${NOTIFY_WA_ID: -4})"; return 0; fi
  err=$(echo "$res" | json_get error.code)
  if [[ "$err" == "131047" || "$err" == "131026" ]]; then
    payload=$(TO="$NOTIFY_WA_ID" TPL="${NOTIFY_TEMPLATE:-service_restarted}" P1="$(date '+%d-%m-%Y %H:%M')" P2="$status" node -e '
      const p = (t) => ({ type: "text", text: t.replace(/\s+/g, " ").slice(0, 200) || "-" });
      process.stdout.write(JSON.stringify({ messaging_product: "whatsapp", to: process.env.TO, type: "template",
        template: { name: process.env.TPL, language: { code: "en" },
          components: [{ type: "body", parameters: [p(process.env.P1), p(process.env.P2)] }] } }))')
    res=$(curl -s -X POST "$GRAPH/$WHATSAPP_PHONE_NUMBER_ID/messages" \
      -H "Authorization: Bearer $WHATSAPP_ACCESS_TOKEN" -H "Content-Type: application/json" -d "$payload")
    if [[ -n "$(echo "$res" | json_get messages.0.id)" ]]; then ok "WhatsApp alert sent as template (24 h window closed)"; return 0; fi
    warn "WhatsApp alert not delivered: 24 h window closed and template '${NOTIFY_TEMPLATE:-service_restarted}' is not approved ($(echo "$res" | json_get error.message | cut -c1-120))"
    warn "submit it once with: npm run whatsapp:templates -- --create"
    return 0
  fi
  warn "WhatsApp alert failed: $(echo "$res" | json_get error.message | cut -c1-160)"
}

# Any non-zero exit (die, a failed command under set -e, Ctrl-C) sends a failure alert.
on_exit() {
  local rc=$1
  [[ $rc -eq 0 ]] && return 0
  printf '\n\033[31m✗ MoneyMate start failed during: %s\033[0m\n' "$STEP" >&2
  notify "⚠️ MoneyMate failed to start on $(hostname -s) at $(date '+%H:%M') - step: $STEP. Run scripts/start.sh again or check .run/cloudflared.log and docker compose logs." "failed during $STEP" || true
}
trap 'on_exit $?' EXIT

for cmd in docker cloudflared curl node; do
  command -v "$cmd" >/dev/null || die "$cmd is not installed"
done

# ------------------------------------------------------------------ 1. Docker
STEP="Docker Desktop"
say "Docker Desktop"
if ! docker info >/dev/null 2>&1; then
  open -a Docker
  wait_for 180 docker info || die "Docker Desktop did not start within 3 minutes"
fi
ok "running"

# ------------------------------------------------------------------ 2. services
STEP="docker compose"
say "Services (docker compose up -d $BUILD)"
docker compose up -d $BUILD --remove-orphans >/dev/null 2>&1 || { docker compose up -d $BUILD; die "docker compose up failed"; }
STEP="waiting for services to become healthy"
ready() { [[ "$(curl -sf --max-time 5 "http://127.0.0.1:$HOST_PORT/health/ready")" == *'"status":"ok"'* ]]; }
wait_for 180 ready || die "API not ready on 127.0.0.1:$HOST_PORT (see: docker compose logs backend)"
all_healthy() {
  local n; n=$(docker compose ps --format '{{.Health}}' 2>/dev/null | grep -c '^healthy$' || true)
  [[ "$n" -ge 5 ]]
}
wait_for 120 all_healthy || die "not every container is healthy (see: docker compose ps)"
ok "API, worker, Postgres, Redis and reporting service healthy (API on 127.0.0.1:$HOST_PORT)"

# ------------------------------------------------------------------ 3. tunnel
STEP="public tunnel"
say "Public HTTPS tunnel"
URL=""
public_ok() { [[ "$(curl -sf --max-time 10 "$URL/health")" == *'"status":"ok"'* ]]; }
if [[ -f "$TUNNEL_PID" ]] && kill -0 "$(cat "$TUNNEL_PID")" 2>/dev/null && [[ -s "$TUNNEL_URL" ]]; then
  URL=$(cat "$TUNNEL_URL")
  if public_ok; then ok "reusing running tunnel $URL"; else
    warn "running tunnel is not answering - restarting it"
    kill "$(cat "$TUNNEL_PID")" 2>/dev/null || true; URL=""
  fi
fi
if [[ -z "$URL" ]]; then
  : >"$TUNNEL_LOG"
  nohup cloudflared tunnel --no-autoupdate --url "http://localhost:$HOST_PORT" >>"$TUNNEL_LOG" 2>&1 &
  echo $! >"$TUNNEL_PID"
  disown || true
  tunnel_up() {
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -1)
    [[ -n "$URL" ]] && grep -q "Registered tunnel connection" "$TUNNEL_LOG"
  }
  wait_for 60 tunnel_up || die "cloudflared did not come up (see .run/cloudflared.log)"
  URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -1)
  echo "$URL" >"$TUNNEL_URL"
  wait_for 90 public_ok || die "tunnel $URL does not reach the API"
  ok "new tunnel $URL"
fi

# ------------------------------------------------------------------ 4. Meta webhook
STEP="Meta webhook registration"
say "Meta webhook"
[[ -n "${WHATSAPP_ACCESS_TOKEN:-}" && -n "${WHATSAPP_APP_SECRET:-}" && -n "${WHATSAPP_VERIFY_TOKEN:-}" ]] ||
  die "WhatsApp credentials missing in .env"
APP_ID=$(graph_get debug_token "$WHATSAPP_ACCESS_TOKEN" --data-urlencode "input_token=$WHATSAPP_ACCESS_TOKEN" | json_get data.app_id)
[[ -n "$APP_ID" ]] || die "could not read the app id from the access token (token expired?)"
CALLBACK="$URL/webhooks/whatsapp"
CURRENT=$(graph_get "$APP_ID/subscriptions" "$APP_ID|$WHATSAPP_APP_SECRET" | json_get data.0.callback_url)
if [[ "$CURRENT" == "$CALLBACK" ]]; then
  ok "already pointing at $CALLBACK"
else
  # Meta calls the callback with the verify token before accepting it.
  RES=$(curl -s -X POST "$GRAPH/$APP_ID/subscriptions" \
    --data-urlencode "object=whatsapp_business_account" --data-urlencode "callback_url=$CALLBACK" \
    --data-urlencode "verify_token=$WHATSAPP_VERIFY_TOKEN" --data-urlencode "fields=messages" \
    --data-urlencode "access_token=$APP_ID|$WHATSAPP_APP_SECRET")
  [[ "$(echo "$RES" | json_get success)" == "true" ]] || die "Meta refused the webhook: $(echo "$RES" | json_get error.message)"
  ok "registered and verified $CALLBACK"
fi
if [[ -n "${WHATSAPP_BUSINESS_ACCOUNT_ID:-}" ]]; then
  # Make sure the business account delivers its messages to this app (idempotent).
  RES=$(curl -s -X POST "$GRAPH/$WHATSAPP_BUSINESS_ACCOUNT_ID/subscribed_apps" -H "Authorization: Bearer $WHATSAPP_ACCESS_TOKEN")
  [[ "$(echo "$RES" | json_get success)" == "true" ]] && ok "WhatsApp business account subscribed to the app" ||
    warn "could not confirm the business-account subscription: $(echo "$RES" | json_get error.message)"
fi

# ------------------------------------------------------------------ 5. alert
STEP="owner alert"
trap - EXIT
say "WhatsApp alert"
notify "✅ MoneyMate restarted on $(hostname -s) at $(date '+%d-%m-%Y %H:%M'). All services are healthy and WhatsApp is connected - send me your expenses as usual." \
  "all services healthy, webhook connected"

printf '\n\033[1;32mMoneyMate is running.\033[0m  API http://127.0.0.1:%s  ·  public %s\n' "$HOST_PORT" "$URL"
printf 'Stop with scripts/stop.sh  ·  logs: docker compose logs -f backend worker  ·  tunnel log: .run/cloudflared.log\n'
