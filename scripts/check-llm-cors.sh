#!/usr/bin/env bash
# Check CORS of an OpenAI-compatible API server for direct browser requests (before editing the CSP by hand, see README). No key needed or accepted.
# Usage: scripts/check-llm-cors.sh [BASE_URL] [ORIGIN]
# Exit code: 0 - all checks PASS, 1 - at least one FAIL.
set -uo pipefail

BASE="${1:-https://router.example.com/v1}"
ORIGIN="${2:-https://wiki.example.com}"
BASE="${BASE%/}"
fail=0

lower() { tr '[:upper:]' '[:lower:]'; }

check() { # $1 path, $2 request method
  local path="$1" method="$2" url hdrs status acao acam acah acexp
  url="$BASE$path"
  echo "== OPTIONS $url (Origin: $ORIGIN, Request-Method: $method)"
  hdrs="$(curl --silent --show-error --max-time 10 -o /dev/null -D - -X OPTIONS \
    -H "Origin: $ORIGIN" \
    -H "Access-Control-Request-Method: $method" \
    -H 'Access-Control-Request-Headers: authorization,content-type' \
    "$url" 2>&1 | tr -d '\r')" || true
  status="$(printf '%s\n' "$hdrs" | head -n1 | awk '{print $2}')"
  echo "$hdrs" | grep -i '^access-control-\|^vary:\|^HTTP/' | sed 's/^/   /'
  hget() { printf '%s\n' "$hdrs" | grep -i "^$1:" | head -n1 | cut -d: -f2- | sed 's/^ *//'; }
  acao="$(hget access-control-allow-origin)"
  acam="$(hget access-control-allow-methods | lower)"
  acah="$(hget access-control-allow-headers | lower)"
  acexp="$(hget access-control-expose-headers | lower)"

  if [[ "$status" =~ ^2[0-9][0-9]$ ]]; then echo "PASS status $status"; else echo "FAIL status ${status:-no response} (expected 2xx/204)"; fail=1; fi
  if [[ "$acao" == "$ORIGIN" ]]; then echo "PASS Allow-Origin = $ORIGIN"; else echo "FAIL Allow-Origin: '${acao:-missing}' (expected $ORIGIN)"; fail=1; fi
  if [[ "$acam" == *"$(printf '%s' "$method" | lower)"* || "$acam" == "*" ]]; then echo "PASS Allow-Methods includes $method"; else echo "FAIL Allow-Methods does not include $method: '${acam:-missing}'"; fail=1; fi
  if [[ "$acah" == *authorization* ]]; then echo "PASS Allow-Headers includes authorization"
  elif [[ "$acah" == "*" ]]; then echo "FAIL * does not cover Authorization: list authorization explicitly"; fail=1
  else echo "FAIL Allow-Headers does not include authorization: '${acah:-missing}'"; fail=1; fi
  if [[ "$acah" == *content-type* || "$acah" == "*" ]]; then echo "PASS Allow-Headers includes content-type"; else echo "FAIL Allow-Headers does not include content-type: '${acah:-missing}'"; fail=1; fi
  if [[ "$acexp" == *retry-after* ]]; then echo "PASS Expose-Headers includes retry-after"; else echo "WARN no Access-Control-Expose-Headers: Retry-After (retry on 429 will have no wait-time hint)"; fi
}

check /models GET
check /chat/completions POST

if [[ $fail -eq 0 ]]; then echo "RESULT: PASS"; else echo "RESULT: FAIL (direct browser access is unavailable: enable CORS on the API server or use the /llm/v1 proxy)"; fi
exit $fail
