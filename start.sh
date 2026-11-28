#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[StageCut] ERROR: Node.js is not installed or not in PATH."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[StageCut] Installing dependencies on first run..."
  npm install
fi

URL="http://127.0.0.1:3210"

is_healthy() {
  curl -sf "${URL}/api/health" >/dev/null 2>&1
}

if ! is_healthy; then
  echo "[StageCut] Starting StageCut server in background..."
  nohup npm run dev > stagecut.log 2>&1 &
  for _ in $(seq 1 30); do
    if is_healthy; then
      break
    fi
    sleep 1
  done
fi

if command -v google-chrome >/dev/null 2>&1; then
  google-chrome --app="${URL}" --window-size=1560,940 >/dev/null 2>&1 &
elif command -v microsoft-edge >/dev/null 2>&1; then
  microsoft-edge --app="${URL}" --window-size=1560,940 >/dev/null 2>&1 &
elif [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -na "Google Chrome" --args --app="${URL}" --window-size=1560,940
  elif [ -d "/Applications/Microsoft Edge.app" ]; then
    open -na "Microsoft Edge" --args --app="${URL}" --window-size=1560,940
  else
    open "${URL}"
  fi
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${URL}" >/dev/null 2>&1 &
else
  echo "[StageCut] Open ${URL} in your browser."
fi
