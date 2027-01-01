#!/usr/bin/env bash
# Stop MoneyMate: the public tunnel and all containers. Data (Postgres, Redis,
# reports) stays in the Docker volumes; scripts/start.sh brings it all back.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

stopped=0
# tunnel.pid: ngrok or cloudflared; cloudflared.pid: older versions of start.sh
for PID_FILE in "$ROOT/.run/tunnel.pid" "$ROOT/.run/cloudflared.pid"; do
  if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    kill "$(cat "$PID_FILE")" && stopped=1
  fi
  rm -f "$PID_FILE"
done
[[ $stopped -eq 1 ]] && echo "✓ tunnel stopped" || echo "· tunnel was not running"
rm -f "$ROOT/.run/tunnel-url"

if docker info >/dev/null 2>&1; then
  docker compose stop && echo "✓ containers stopped (data kept)"
else
  echo "· Docker is not running"
fi
echo "Note: while stopped, WhatsApp messages are not received; Meta retries delivery for a while after you start again."
