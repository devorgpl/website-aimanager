#!/usr/bin/env bash
# Shared helpers for the workspace scripts. Source it; do not run it.
set -euo pipefail

WORK_DIR="${WORK_DIR:-/work}"
SITE="$WORK_DIR/site"
SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "ERROR: $*" >&2; exit 1; }
need() { for v in "$@"; do [[ -n "${!v:-}" ]] || die "environment variable $v is not set"; done; }

# Remote path for a path relative to the Joomla root.
remote_path() { local root="${FTP_SITE_ROOT%/}"; echo "${root}/${1#/}"; }

# Run an lftp command script (passed on stdin) against the configured server.
# The password goes through LFTP_PASSWORD (--env-password), never on the command line.
lftp_run() {
  need FTP_HOST FTP_USER FTP_PASSWORD
  local proto="${FTP_PROTOCOL:-ftpes}" url port
  case "$proto" in
    ftp)   url="ftp://$FTP_HOST";  port="${FTP_PORT:-21}" ;;
    ftpes) url="ftp://$FTP_HOST";  port="${FTP_PORT:-21}" ;;
    ftps)  url="ftps://$FTP_HOST"; port="${FTP_PORT:-990}" ;;
    sftp)  url="sftp://$FTP_HOST"; port="${FTP_PORT:-22}" ;;
    *) die "FTP_PROTOCOL must be ftp, ftpes, ftps or sftp (got $proto)" ;;
  esac
  local settings="set xfer:clobber on; set net:max-retries 2; set net:timeout 30; set net:reconnect-interval-base 5; set cmd:fail-exit yes; set ftp:passive-mode ${FTP_PASSIVE:-on}; set ssl:verify-certificate ${FTP_VERIFY_CERT:-yes};"
  case "$proto" in
    ftp)   settings+=" set ftp:ssl-allow no;" ;;
    ftpes) settings+=" set ftp:ssl-force yes; set ftp:ssl-protect-data yes;" ;;
    sftp)  settings+=" set sftp:auto-confirm yes;" ;;
  esac
  LFTP_PASSWORD="$FTP_PASSWORD" lftp -p "$port" -u "$FTP_USER" --env-password -e "$settings" "$url"
}

# ---- 404 budget for requests to the website -------------------------------------
# Security gates (fail2ban & co.) may ban clients that cause many 404s. Every 404 the agent
# causes on the site is recorded; after HTTP_404_LIMIT within HTTP_404_WINDOW seconds all
# further website requests are refused until the window has passed.
HTTP_404_LOG="$WORK_DIR/tmp/.http-404.log"

http_guard_check() {
  local limit="${HTTP_404_LIMIT:-3}" window="${HTTP_404_WINDOW:-900}" now count
  now="$(date +%s)"
  [[ -f "$HTTP_404_LOG" ]] || return 0
  count="$(awk -v t=$((now - window)) '$1 > t' "$HTTP_404_LOG" | wc -l)"
  if [[ "$count" -ge "$limit" ]]; then
    echo "BLOCKED: $count requests ended in 404 in the last $((window / 60)) min (limit $limit). To protect this host from"
    echo "the site's security gate, no more website requests until the window passes. Recent 404s:"
    awk -v t=$((now - window)) '$1 > t {print "  - " $2}' "$HTTP_404_LOG"
    echo "Use only URLs/IDs you have confirmed (just menu-items, just articles-find); do not guess."
    exit 4
  fi
}

http_guard_record() { # <status> <url>
  if [[ "$1" == 404 || "$1" == 410 ]]; then
    mkdir -p "$(dirname "$HTTP_404_LOG")"
    echo "$(date +%s) $2" >>"$HTTP_404_LOG"
  fi
}
