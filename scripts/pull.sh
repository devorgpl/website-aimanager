#!/usr/bin/env bash
# Take the live version of files/directories into site/ and commit it ("live: ...").
#   pull.sh <path> [path...]     paths relative to the Joomla root (or to site/)
source "$(dirname "$0")/lib.sh"
need FTP_SITE_ROOT
cd "$WORK_DIR"
[[ $# -gt 0 ]] || die "usage: just pull <path> [path...]"

script=""
paths=()
for p in "$@"; do
  rel="${p#site/}"; rel="${rel#/}"; rel="${rel%/}"
  [[ "$rel" != *..* ]] || die "invalid path $p"
  [[ "$rel" == configuration.php ]] && die "configuration.php is never pulled"
  paths+=("site/$rel")
  mkdir -p "$SITE/$(dirname "$rel")"
  # A directory (trailing / or known locally as one) is mirrored, anything else is fetched as a file.
  if [[ "$p" == */ || -d "$SITE/$rel" ]]; then
    script+="$(printf 'mirror --overwrite --no-perms %q %q' "$(remote_path "$rel")" "$SITE/$rel")"$'\n'
  else
    script+="$(printf 'get %q -o %q' "$(remote_path "$rel")" "$SITE/$rel")"$'\n'
  fi
done
printf '%sbye\n' "$script" | lftp_run || die "download failed"
git add -A -- "${paths[@]}"
if git diff --cached --quiet -- "${paths[@]}"; then
  echo "live copy equals git for: $*"
else
  git diff --cached --stat -- "${paths[@]}"
  git commit -q -m "live: pulled $*" --trailer "Requested-by: ${REQUESTED_BY:-agent}"
  echo "committed live version as $(git rev-parse --short HEAD)"
fi
