#!/usr/bin/env bash
# Joomla Web Services API (Joomla 4/5/6): /api/index.php/v1/<endpoint>
#   api.sh <GET|POST|PATCH|DELETE> <endpoint> [json | @file]
# Prints the response body. Exits 1 on HTTP >= 400.
source "$(dirname "$0")/lib.sh"
need JOOMLA_URL JOOMLA_API_TOKEN
METHOD="${1:?usage: just api <METHOD> <endpoint> [json|@file]}"
ENDPOINT="${2:?usage: just api <METHOD> <endpoint> [json|@file]}"
DATA="${3:-}"
URL="${JOOMLA_URL%/}/api/index.php/v1/${ENDPOINT#/}"

args=(-sS -X "${METHOD^^}" -H "Accept: application/vnd.api+json" -H "Content-Type: application/json"
      -H @"$WORK_DIR/tmp/.api-headers" -o "$WORK_DIR/tmp/.api-body" -w '%{http_code}')
mkdir -p "$WORK_DIR/tmp"
http_guard_check
( umask 077; printf 'X-Joomla-Token: %s\n' "$JOOMLA_API_TOKEN" >"$WORK_DIR/tmp/.api-headers" )
if [[ -n "$DATA" ]]; then
  if [[ "$DATA" == @* ]]; then args+=(--data-binary "@${DATA#@}"); else args+=(--data-binary "$DATA"); fi
fi
code="$(curl "${args[@]}" "$URL")" || { rm -f "$WORK_DIR/tmp/.api-headers"; die "request to $URL failed"; }
rm -f "$WORK_DIR/tmp/.api-headers"
http_guard_record "$code" "$METHOD $ENDPOINT"
body="$(cat "$WORK_DIR/tmp/.api-body")"; rm -f "$WORK_DIR/tmp/.api-body"
if jq -e . >/dev/null 2>&1 <<<"$body"; then jq . <<<"$body"; else printf '%s\n' "$body"; fi
if [[ "$code" -ge 400 ]]; then echo "HTTP $code from $METHOD $ENDPOINT" >&2; exit 1; fi
