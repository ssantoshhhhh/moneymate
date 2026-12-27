#!/usr/bin/env bash
# Stop MoneyMate: the public tunnel and all containers. Data (Postgres, Redis,
# reports) stays in the Docker volumes; scripts/start.sh brings it all back.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PID_FILE="$ROOT/.run/cloudflared.pid"
if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  kill "$(cat "$PID_FILE")" && echo "✓ tunnel stopped"
else
  echo "· tunnel was not running"
fi
rm -f "$PID_FILE" "$ROOT/.run/tunnel-url"

if docker info >/dev/null 2>&1; then
  docker compose stop && echo "✓ containers stopped (data kept)"
else
  echo "· Docker is not running"
fi
echo "Note: while stopped, WhatsApp messages are not received; Meta retries delivery for a while after you start again."
