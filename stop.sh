#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$DIR/.server.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "No .server.pid found; T3 Deck is not managed by start.sh"
  exit 0
fi

PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if [ -z "$PID" ]; then
  rm -f "$PID_FILE"
  echo "Removed empty .server.pid"
  exit 0
fi

if ! kill -0 "$PID" 2>/dev/null; then
  rm -f "$PID_FILE"
  echo "Process $PID is no longer running; cleaned up .server.pid"
  exit 0
fi

kill "$PID"
for _ in $(seq 1 30); do
  if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "Stopped T3 Deck (pid $PID)"
    exit 0
  fi
  sleep 0.1
done

kill -9 "$PID" 2>/dev/null || true
rm -f "$PID_FILE"
echo "Force-stopped T3 Deck (pid $PID)"
