#!/usr/bin/env bash
# Upload the site/ files changed in a commit to the live site over FTP.
#   deploy.sh [rev]          default rev: HEAD
# Env: DEPLOY_FORCE=1 skips the drift check, DEPLOY_DELETE=1 also deletes files the commit removed.
source "$(dirname "$0")/lib.sh"
need FTP_SITE_ROOT
cd "$WORK_DIR"

REV="${1:-HEAD}"
SHA="$(git rev-parse --verify "$REV^{commit}")" || die "unknown revision $REV"
PARENT="$(git rev-parse --verify -q "$SHA^" || true)"
[[ -n "$PARENT" ]] || die "$REV has no parent; nothing to diff against"

mapfile -t CHANGES < <(git diff-tree --no-commit-id -r --no-renames --name-status "$PARENT" "$SHA" -- site/)
[[ ${#CHANGES[@]} -gt 0 ]] || { echo "commit $(git rev-parse --short "$SHA") changes nothing in site/"; exit 0; }

UPLOAD=() DELETE=()
for line in "${CHANGES[@]}"; do
  status="${line%%$'\t'*}" path="${line#*$'\t'}" rel="${path#site/}"
  case "$rel" in
    configuration.php) die "refusing to deploy configuration.php" ;;
    installation/*) die "refusing to deploy installation/" ;;
  esac
  case "$status" in
    A|M|T) UPLOAD+=("$rel") ;;
    D) DELETE+=("$rel") ;;
    *) die "unexpected change status $status for $path" ;;
  esac
done

# 1. PHP syntax check of the committed versions.
for rel in "${UPLOAD[@]}"; do
  if [[ "$rel" == *.php ]]; then
    git show "$SHA:site/$rel" | php -l >/dev/null 2>"$WORK_DIR/tmp/lint.err" \
      || { cat "$WORK_DIR/tmp/lint.err"; die "PHP syntax error in $rel; not deploying"; }
  fi
done

# 2. Drift check: the live file must equal the parent version (or be absent for new files).
DRIFT_DIR="$WORK_DIR/tmp/drift"
if [[ "${DEPLOY_FORCE:-0}" != 1 ]]; then
  rm -rf "$DRIFT_DIR"; mkdir -p "$DRIFT_DIR"
  script=""
  for rel in "${UPLOAD[@]}" "${DELETE[@]}"; do
    mkdir -p "$DRIFT_DIR/$(dirname "$rel")"
    script+="$(printf 'get %q -o %q || echo MISSING' "$(remote_path "$rel")" "$DRIFT_DIR/$rel")"$'\n'
  done
  printf '%sbye\n' "$script" | lftp_run >/dev/null 2>&1 || true
  drift=()
  for rel in "${UPLOAD[@]}" "${DELETE[@]}"; do
    live="$DRIFT_DIR/$rel"
    if git cat-file -e "$PARENT:site/$rel" 2>/dev/null; then
      if [[ ! -f "$live" ]]; then
        drift+=("$rel (missing on live site)")
      elif ! cmp -s <(git show "$PARENT:site/$rel") "$live"; then
        drift+=("$rel (live file differs from git)")
      fi
    elif [[ -f "$live" ]] && ! cmp -s <(git show "$SHA:site/$rel") "$live"; then
      drift+=("$rel (new in git, but a different file already exists live)")
    fi
  done
  if [[ ${#drift[@]} -gt 0 ]]; then
    echo "DRIFT: the live site changed since the last backup/deploy:"
    printf '  - %s\n' "${drift[@]}"
    echo "Live copies are in tmp/drift/. Run 'just pull <path>' to take the live version into git,"
    echo "redo the change on top of it, then deploy again. Not deploying."
    exit 3
  fi
fi

# 3. Upload: write to a temporary name, then rename over the target.
STAGE="$WORK_DIR/tmp/deploy"
rm -rf "$STAGE"; mkdir -p "$STAGE"
script=""
declare -A dirs=()
for rel in "${UPLOAD[@]}"; do
  mkdir -p "$STAGE/$(dirname "$rel")"
  git show "$SHA:site/$rel" >"$STAGE/$rel"
  d="$(dirname "$rel")"
  if [[ -z "${dirs[$d]:-}" && "$d" != . ]]; then
    script+="$(printf 'mkdir -p -f %q' "$(remote_path "$d")")"$'\n'
    dirs[$d]=1
  fi
  remote="$(remote_path "$rel")"
  tmp="$remote.agent-upload"
  script+="$(printf 'put %q -o %q' "$STAGE/$rel" "$tmp")"$'\n'
  script+="$(printf 'mv %q %q || (rm -f %q && mv %q %q)' "$tmp" "$remote" "$remote" "$tmp" "$remote")"$'\n'
done
if [[ ${#DELETE[@]} -gt 0 ]]; then
  if [[ "${DEPLOY_DELETE:-0}" == 1 ]]; then
    for rel in "${DELETE[@]}"; do script+="$(printf 'rm -f %q' "$(remote_path "$rel")")"$'\n'; done
  else
    echo "NOTE: not deleting ${#DELETE[@]} file(s) removed in git (set DEPLOY_DELETE=1):"
    printf '  - %s\n' "${DELETE[@]}"
  fi
fi
printf '%sbye\n' "$script" | lftp_run || die "upload failed; the live site may be partly updated. Check with 'just drift' and redeploy."
rm -rf "$STAGE" "$DRIFT_DIR"

echo "deployed $(git rev-parse --short "$SHA"): ${#UPLOAD[@]} uploaded$([[ "${DEPLOY_DELETE:-0}" == 1 ]] && echo ", ${#DELETE[@]} deleted")"
printf '  + %s\n' "${UPLOAD[@]}"
[[ "${DEPLOY_DELETE:-0}" == 1 && ${#DELETE[@]} -gt 0 ]] && printf '  - %s\n' "${DELETE[@]}"
git tag -f deployed "$SHA" >/dev/null
exit 0
