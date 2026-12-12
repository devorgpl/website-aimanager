#!/usr/bin/env bash
# Check a live page: HTTP status, PHP/Joomla error markers, and optionally expected text.
#   check-live.sh [url-or-path] [expected text]
source "$(dirname "$0")/lib.sh"
need JOOMLA_URL
target="${1:-/}"
expect="${2:-}"
if [[ "$target" =~ ^https?:// ]]; then url="$target"; else url="${JOOMLA_URL%/}/${target#/}"; fi
sep='?'; [[ "$url" == *\?* ]] && sep='&'
body="$WORK_DIR/tmp/check-live.html"; mkdir -p "$WORK_DIR/tmp"
http_guard_check

read -r code time size < <(curl -sS -L --max-time 60 -A "joomla-agent-check/1.0" -H "Cache-Control: no-cache" \
  -o "$body" -w '%{http_code} %{time_total} %{size_download}\n' "${url}${sep}agentcheck=$(date +%s)") \
  || die "request to $url failed"
http_guard_record "$code" "$url"

problems=()
[[ "$code" -lt 400 ]] || problems+=("HTTP $code")
if grep -qiE 'Fatal error|Parse error|Uncaught (Error|Exception)|Stack trace:|<b>(Warning|Notice|Deprecated)</b>|An error has occurred|The requested page can.t be found' "$body"; then
  problems+=("error text in page: $(grep -oiE 'Fatal error[^<]{0,150}|Parse error[^<]{0,150}|Uncaught [^<]{0,150}|An error has occurred[^<]{0,80}|<b>(Warning|Notice|Deprecated)</b>[^<]{0,150}|The requested page can.t be found' "$body" | head -1)")
fi
[[ "$size" -gt 500 ]] || problems+=("suspiciously small page ($size bytes)")
if [[ -n "$expect" ]] && ! grep -qF -- "$expect" "$body"; then problems+=("expected text not found: $expect"); fi

echo "$url -> HTTP $code, ${size} bytes, ${time}s"
if [[ ${#problems[@]} -gt 0 ]]; then
  printf 'PROBLEM: %s\n' "${problems[@]}"
  exit 1
fi
echo "OK"
