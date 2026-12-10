#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-3774}"
HOST="${HOST:-127.0.0.1}"
PID_FILE="$DIR/.server.pid"
LOG_FILE="$DIR/.server.log"
HEALTH_URL="http://$HOST:$PORT/api/health"

open_browser() {
  local url="$1"
  if command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  else
    echo "Open $url in your browser"
  fi
}

OPEN_BROWSER=1
for arg in "$@"; do
  case "$arg" in
    --no-open)
      OPEN_BROWSER=0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--no-open]" >&2
      exit 2
      ;;
  esac
done

if [ -f "$PID_FILE" ]; then
  EXISTING_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$EXISTING_PID" ] && kill -0 "$EXISTING_PID" 2>/dev/null; then
    if curl -sf "$HEALTH_URL" >/dev/null 2>&1; then
      echo "T3 Deck is already running (pid $EXISTING_PID) at http://$HOST:$PORT"
      if [ "$OPEN_BROWSER" -eq 1 ]; then
        open_browser "http://$HOST:$PORT"
      fi
      exit 0
    fi
  fi
  rm -f "$PID_FILE"
fi

if curl -sf "$HEALTH_URL" >/dev/null 2>&1; then
  echo "T3 Deck is already listening at http://$HOST:$PORT"
  if [ "$OPEN_BROWSER" -eq 1 ]; then
    open_browser "http://$HOST:$PORT"
  fi
  exit 0
fi

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Error: node binary not found in PATH" >&2
  exit 1
fi

HOST="$HOST" PORT="$PORT" nohup "$NODE_BIN" --no-warnings=ExperimentalWarning "$DIR/server.mjs" </dev/null >>"$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$NEW_PID" 2>/dev/null; then
    echo "Server exited unexpectedly. Check $LOG_FILE" >&2
    rm -f "$PID_FILE"
    exit 1
  fi
  if curl -sf "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.1
done

if [ "$READY" -ne 1 ]; then
  echo "Timed out waiting for $HEALTH_URL. Check $LOG_FILE" >&2
  exit 1
fi

echo "T3 Deck started (pid $NEW_PID) at http://$HOST:$PORT"
if [ "$OPEN_BROWSER" -eq 1 ]; then
  open_browser "http://$HOST:$PORT"
fi
