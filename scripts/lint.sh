#!/usr/bin/env bash
# PHP syntax check of .php files changed in the working tree, the index, or the given revision.
#   lint.sh [rev]
source "$(dirname "$0")/lib.sh"
cd "$WORK_DIR"
if [[ -n "${1:-}" ]]; then
  mapfile -t files < <(git diff-tree --no-commit-id -r --name-only --diff-filter=AMT "$1" -- 'site/*.php')
else
  mapfile -t files < <( { git diff --name-only --diff-filter=AMT HEAD -- 'site/*.php'; git ls-files --others --exclude-standard -- 'site/*.php'; } | sort -u)
fi
[[ ${#files[@]} -gt 0 ]] || { echo "no changed PHP files"; exit 0; }
fail=0
for f in "${files[@]}"; do
  if [[ -f "$f" ]]; then php -l "$f" || fail=1; fi
done
exit $fail
