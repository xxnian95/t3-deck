#!/usr/bin/env bash
set -euo pipefail

LABEL="com.local.t3-deck"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
if [ -f "$PLIST_PATH" ]; then
  rm -f "$PLIST_PATH"
  echo "Removed $PLIST_PATH"
else
  echo "No plist found at $PLIST_PATH"
fi
