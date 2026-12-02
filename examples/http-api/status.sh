#!/usr/bin/env sh
# Read the KILLJOY desktop agent's local HTTP API (loopback only) and submit a rulebook.
# Reads need no token. Writes need the bridge token from [bridge] token in killjoy.toml
# (C:\ProgramData\Killjoy\killjoy.toml on Windows). Needs curl; jq is optional.
#
#   ./status.sh                       read state, stats and accounts
#   KILLJOY_TOKEN=... ./status.sh post   also submit example-rulebook-3-rules.json
set -eu

BASE="${KILLJOY_URL:-http://127.0.0.1:47600}"
DIR="$(cd "$(dirname "$0")" && pwd)"
pretty() { if command -v jq >/dev/null 2>&1; then jq .; else cat; fi; }

echo "--- GET /v1/state"
curl -s "$BASE/v1/state" | pretty
echo "--- GET /v1/stats"
curl -s "$BASE/v1/stats" | pretty
echo "--- GET /v1/accounts"
curl -s "$BASE/v1/accounts" | pretty

if [ "${1:-}" = "post" ]; then
  : "${KILLJOY_TOKEN:?set KILLJOY_TOKEN to the bridge token}"
  echo "--- POST /v1/rulebook"
  # The body is {"token": "...", "rulebook": {...}}.
  { printf '{"token":"%s","rulebook":' "$KILLJOY_TOKEN"; cat "$DIR/example-rulebook-3-rules.json"; printf '}'; } |
    curl -s -X POST "$BASE/v1/rulebook" -H "Content-Type: application/json" --data-binary @- | pretty
fi
