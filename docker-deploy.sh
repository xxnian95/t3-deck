#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker CLI not found in PATH" >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not running. Open Docker Desktop first." >&2
  exit 1
fi

if [ -f "$DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$DIR/.env"
  set +a
fi

if [ -x "$DIR/stop.sh" ]; then
  "$DIR/stop.sh" || true
fi

PORT="${PORT:-3774}"
BIND_HOST="${T3_DECK_BIND:-127.0.0.1}"
CHECK_HOST="$BIND_HOST"
if [ "$CHECK_HOST" = "0.0.0.0" ] || [ "$CHECK_HOST" = "::" ]; then
  CHECK_HOST="127.0.0.1"
fi

if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  HOST_PIDS="$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN || true)"
  for p in $HOST_PIDS; do
    CMD="$(ps -p "$p" -o command= 2>/dev/null || true)"
    if [[ "$CMD" == *"server.mjs"* ]]; then
      kill "$p" 2>/dev/null || true
      sleep 0.5
    fi
  done
fi

docker compose up -d --build

HEALTH_URL="http://$CHECK_HOST:$PORT/api/health"
READY=0
for _ in $(seq 1 60); do
  STATUS="$(docker inspect --format '{{.State.Health.Status}}' t3-deck 2>/dev/null || echo 'starting')"
  if [ "$STATUS" = "healthy" ] && curl -sf "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.5
done

if [ "$READY" -ne 1 ]; then
  echo "Container did not become healthy in time:" >&2
  docker logs --tail 40 t3-deck >&2 || true
  exit 1
fi

echo "Deployed t3-deck container (restart: unless-stopped) at http://$CHECK_HOST:$PORT"
docker inspect --format 'status={{.State.Status}} health={{.State.Health.Status}} restart={{.HostConfig.RestartPolicy.Name}}' t3-deck
