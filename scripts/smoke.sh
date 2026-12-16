#!/usr/bin/env bash
# Local smoke test for the MCP server against an already-running Aniron API.
#   apps/mcp/scripts/smoke.sh
# Env:
#   ANIRON_API_BASE_URL  default http://localhost:4100
#   MCP_ENV              local|staging|production: pick the API origin (pnpm smoke:local ...)
#   MCP_PORT             default 4200
#   ANIRON_API_KEY       optional; without it the get_balance check is SKIPPED (not passed)
#   SMOKE_MINT_DEV_KEY=1 mint a throwaway key (new trial user per run) from a LOCAL API in AUTH_MODE=dev (x-dev-user
#                        header; refused by any real deployment) when ANIRON_API_KEY is unset
# Starts the server from source (tsx), runs the checks, always stops the process it started.
set -u
cd "$(dirname "$0")/.."

# MCP_ENV=local|staging|production picks the API origin. Runtime config for deployed envs lives in
# infra-enya (rhodes `mcp_environment`), not in committed env files; explicit env vars win.
case "${MCP_ENV:-}" in
  "") ;;
  local) : "${ANIRON_API_BASE_URL:=http://localhost:4100}" ;;
  staging) : "${ANIRON_API_BASE_URL:=https://api.staging.aniron.ai}" ;;
  production) : "${ANIRON_API_BASE_URL:=https://api.aniron.ai}" ;;
  *) echo "MCP_ENV must be local|staging|production"; exit 2 ;;
esac
API="${ANIRON_API_BASE_URL:-http://localhost:4100}"
PORT="${MCP_PORT:-4200}"
URL="http://localhost:$PORT/mcp"
H=(-H 'content-type: application/json' -H 'accept: application/json, text/event-stream')
FAILS=0
LOG="$(mktemp)"

pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAILS=$((FAILS + 1)); }
skip() { echo "SKIP  $1"; }

if ! curl -fsS -m 10 "$API/healthz" >/dev/null 2>&1; then
  echo "API not reachable at $API (start it: pnpm --filter @rhodes/api dev)"; exit 2
fi
if curl -fsS "localhost:$PORT/healthz" >/dev/null 2>&1; then
  echo "port $PORT already in use; set MCP_PORT"; exit 2
fi

ANIRON_API_BASE_URL="$API" PORT="$PORT" pnpm exec tsx src/http.ts >"$LOG" 2>&1 &
PID=$!
trap 'kill "$PID" 2>/dev/null; rm -f "$LOG"' EXIT

for _ in $(seq 1 30); do
  curl -fsS "localhost:$PORT/healthz" >/dev/null 2>&1 && break
  kill -0 "$PID" 2>/dev/null || { echo "server exited:"; cat "$LOG"; exit 2; }
  sleep 0.5
done

rpc() { # rpc <json> [extra curl args]
  local body="$1"; shift
  curl -sS "${H[@]}" "$@" "$URL" -d "$body"
}
check() { # check <name> <expected substring> <response>
  if printf '%s' "$3" | grep -q -- "$2"; then pass "$1"; else fail "$1 (missing: $2)"; printf '  got: %s\n' "$(printf '%s' "$3" | head -c 300)"; fi
}

check "healthz" '"status":"ok"' "$(curl -sS "localhost:$PORT/healthz")"

R=$(rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}')
check "initialize" 'protocolVersion' "$R"

R=$(rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
for t in list_models estimate_cost get_balance; do check "tools/list has $t" "\"$t\"" "$R"; done

R=$(rpc '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_models","arguments":{"limit":3}}}')
check "list_models returns aniron models" 'aniron/' "$R"

MODEL=$(curl -sS "$API/v1/models" | grep -o '"id":"aniron/[^"]*"' | head -1 | cut -d'"' -f4)
R=$(rpc "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"estimate_cost\",\"arguments\":{\"model\":\"${MODEL:-aniron/llama-3.3-70b}\",\"input_tokens\":10000,\"output_tokens\":2000}}}")
check "estimate_cost ${MODEL:-aniron/llama-3.3-70b}" 'estimated_cost_usd' "$R"

KEY="${ANIRON_API_KEY:-}"
if [ -z "$KEY" ] && [ "${SMOKE_MINT_DEV_KEY:-}" = 1 ]; then
  KEY=$(curl -sS -X POST "$API/v1/keys" -H 'content-type: application/json' \
    -H "x-dev-user: mcp-smoke-$(date +%s)@example.com" -d '{"alias":"mcp-smoke"}' | grep -o '"key":"[^"]*"' | cut -d'"' -f4)
fi
if [ -n "$KEY" ]; then
  R=$(rpc '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"get_balance","arguments":{}}}' -H "authorization: Bearer $KEY")
  if printf '%s' "$R" | grep -q '"isError":true'; then fail "get_balance with key"; printf '  got: %s\n' "$(printf '%s' "$R" | head -c 300)"
  else check "get_balance with key" 'result' "$R"; fi
else
  skip "get_balance (no key: mint one in the portal, then export ANIRON_API_KEY=sk-...; dev minting is once per trial identity)"
fi

R=$(rpc '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_balance","arguments":{}}}')
check "get_balance without key is a clean tool error" '"isError":true' "$R"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL PASS"; else echo "$FAILS FAILED"; exit 1; fi
