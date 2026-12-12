#!/usr/bin/env bash
# Revert the site/ and content changes of one commit and push the old versions live.
#   rollback.sh <sha>
source "$(dirname "$0")/lib.sh"
cd "$WORK_DIR"
SHA="$(git rev-parse --verify "${1:?usage: just rollback <sha>}^{commit}")" || die "unknown commit $1"
PARENT="$(git rev-parse --verify -q "$SHA^")" || die "cannot roll back the first commit"
SHORT="$(git rev-parse --short "$SHA")"

mapfile -t CHANGES < <(git diff-tree --no-commit-id -r --no-renames --name-status "$PARENT" "$SHA" -- site/ content-snapshots/)
[[ ${#CHANGES[@]} -gt 0 ]] || die "commit $SHORT changes nothing in site/ or content-snapshots/"
[[ -z "$(git status --porcelain -- site content-snapshots)" ]] || die "workspace has uncommitted changes in site/ or content-snapshots/; commit or discard them first"

snapshots=()
for line in "${CHANGES[@]}"; do
  status="${line%%$'\t'*}" path="${line#*$'\t'}"
  case "$status" in
    A) git rm -q -- "$path" ;;
    *) git checkout "$PARENT" -- "$path" ;;
  esac
  [[ "$path" == content-snapshots/* && "$status" != A ]] && snapshots+=("$path")
done
git commit -q -m "rollback: $SHORT $(git log -1 --format=%s "$SHA")" --trailer "Requested-by: ${REQUESTED_BY:-agent}"
echo "created rollback commit $(git rev-parse --short HEAD)"

if git diff-tree --no-commit-id -r --name-only HEAD -- site/ | grep -q .; then
  DEPLOY_DELETE=1 "$SCRIPTS/deploy.sh" HEAD
fi
for snap in "${snapshots[@]}"; do
  "$SCRIPTS/content.sh" restore "$snap"
done
