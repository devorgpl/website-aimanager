#!/usr/bin/env bash
# Compare live files/directories with git HEAD. Exit 3 when they differ.
#   drift.sh <path> [path...]
source "$(dirname "$0")/lib.sh"
need FTP_SITE_ROOT
cd "$WORK_DIR"
[[ $# -gt 0 ]] || die "usage: just drift <path> [path...]"
OUT="$WORK_DIR/tmp/drift-check"
rm -rf "$OUT"; mkdir -p "$OUT"
script=""
for p in "$@"; do
  rel="${p#site/}"; rel="${rel#/}"; rel="${rel%/}"
  mkdir -p "$OUT/$(dirname "$rel")"
  if [[ "$p" == */ || -d "$SITE/$rel" ]]; then
    script+="$(printf 'mirror --no-perms %q %q || echo MISSING' "$(remote_path "$rel")" "$OUT/$rel")"$'\n'
  else
    script+="$(printf 'get %q -o %q || echo MISSING' "$(remote_path "$rel")" "$OUT/$rel")"$'\n'
  fi
done
printf '%sbye\n' "$script" | lftp_run >/dev/null 2>&1 || true
chmod -R u+rwX "$OUT" 2>/dev/null || true
# Empty directories are not tracked by git; ignore them on both sides.
find "$OUT" -mindepth 1 -type d -empty -delete 2>/dev/null || true
status=0
for p in "$@"; do
  rel="${p#site/}"; rel="${rel#/}"; rel="${rel%/}"
  if [[ ! -e "$OUT/$rel" ]]; then echo "missing on live site: $rel"; status=3; continue; fi
  if [[ ! -e "$SITE/$rel" ]]; then echo "only on live site: $rel"; status=3; continue; fi
  [[ -d "$SITE/$rel" ]] && find "$SITE/$rel" -mindepth 1 -type d -empty -delete 2>/dev/null
  if ! diff -rq "$SITE/$rel" "$OUT/$rel"; then status=3; fi
done
[[ $status == 0 ]] && echo "no drift: live matches git for $*" || echo "live copies are in tmp/drift-check/"
exit $status
