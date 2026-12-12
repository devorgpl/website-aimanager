#!/usr/bin/env bash
# Import the newest Akeeba backup from FTP into site/ and commit it.
#   backup-sync.sh [force]   force = re-import even if the newest set was already synced
# Output markers for the bridge: "NEW_BACKUP <name>", then "DIFFSTAT" followed by git diff --stat.
source "$(dirname "$0")/lib.sh"
need FTP_BACKUP_DIR

FORCE="${1:-}"
BACKUPS="$WORK_DIR/backups"
TMP="$WORK_DIR/tmp"
KEEP="${BACKUP_KEEP:-3}"
MIN_AGE="${BACKUP_MIN_AGE:-120}"   # seconds; younger archives may still be written by Akeeba
mkdir -p "$BACKUPS" "$TMP" "$SITE"
cd "$WORK_DIR"

listing="$(printf 'cls -1 -s --block-size=1 --date --time-style=+%%s %q\nbye\n' "${FTP_BACKUP_DIR%/}/" | lftp_run)" \
  || die "cannot list $FTP_BACKUP_DIR on FTP"

# Pick the newest complete set. Parts of one set share the base name (.j01/.z01 … + .jpa/.zip).
selection="$(python3 -I "$SCRIPTS/pick_backup.py" "$MIN_AGE" <<<"$listing")"

while read -r tag rest; do
  [[ "$tag" == SKIP_FRESH ]] && echo "note: newest backup $rest is younger than ${MIN_AGE}s (Akeeba may still be writing it); will import it on a later check"
  [[ "$tag" == UNSUPPORTED ]] && echo "note: unsupported archives on FTP (encrypted .jps is not supported): $rest"
done <<<"$selection"

if grep -q '^NONE$' <<<"$selection"; then
  grep -q '^SKIP_FRESH' <<<"$selection" || echo "no backup archives (.zip/.jpa) found in $FTP_BACKUP_DIR"
  exit 0
fi

read -r _ NAME KIND < <(grep '^SET ' <<<"$selection")
if [[ "$FORCE" != force && -f "$BACKUPS/.last-synced" && "$(cat "$BACKUPS/.last-synced")" == "$NAME" ]]; then
  echo "no new backup (latest: $NAME)"
  exit 0
fi

echo "downloading $NAME ($KIND)"
DEST="$BACKUPS/$NAME"
# Fresh download: never resume onto files left by an earlier, possibly different, attempt.
rm -rf "$DEST"
mkdir -p "$DEST"
script=""
while read -r _ size part; do
  script+="$(printf 'get %q -o %q' "${FTP_BACKUP_DIR%/}/$part" "$DEST/$part")"$'\n'
done < <(grep '^PART ' <<<"$selection")
printf '%sbye\n' "$script" | lftp_run || die "download of $NAME failed"

while read -r _ size part; do
  actual="$(stat -c %s "$DEST/$part")"
  [[ "$actual" == "$size" ]] || die "size mismatch for $part: remote $size, local $actual"
done < <(grep '^PART ' <<<"$selection")

# Unpack according to the archive type.
EXTRACT="$TMP/extract"
rm -rf "$EXTRACT"
mkdir -p "$EXTRACT"
case "$KIND" in
  zip)
    # 7-Zip reads single and split (.z01, .z02 … .zip) archives directly.
    7z x -y -bd -bso0 -bsp0 -o"$EXTRACT" "$DEST/$NAME.zip" || die "cannot extract $NAME.zip"
    ;;
  jpa)
    python3 -I "$SCRIPTS/unjpa.py" "$DEST/$NAME.jpa" "$EXTRACT"
    ;;
  *) die "unsupported archive type: $KIND" ;;
esac

# Some archives wrap everything in one top folder; find the Joomla root.
ROOT="$EXTRACT"
if [[ ! -e "$ROOT/index.php" ]]; then
  cand="$(find "$EXTRACT" -maxdepth 3 -name index.php -path '*/index.php' -printf '%h\n' | awk '{print length, $0}' | sort -n | head -1 | cut -d' ' -f2-)"
  [[ -n "$cand" ]] && ROOT="$cand"
fi
[[ -e "$ROOT/index.php" ]] || die "no Joomla root (index.php) found in $NAME"

# Keep the SQL dump next to the archive for reference (not tracked in git).
if [[ -d "$ROOT/installation/sql" ]]; then
  mkdir -p "$DEST/sql"
  cp -a "$ROOT/installation/sql/." "$DEST/sql/"
fi

EXCLUDES=(
  --exclude=/.git/ --exclude=/installation/ --exclude=/configuration.php
  --exclude=/cache/ --exclude=/tmp/ --exclude=/logs/
  --exclude=/administrator/cache/ --exclude=/administrator/logs/
  --exclude='*.jpa' --exclude='*.jps' --exclude='*.j[0-9][0-9]'
)
IFS=',' read -ra extra <<<"${BACKUP_EXCLUDES:-}"
for e in "${extra[@]}"; do
  e="$(echo "$e" | xargs)"
  [[ -n "$e" ]] && EXCLUDES+=("--exclude=$e")
done
rsync -a --delete "${EXCLUDES[@]}" "$ROOT/" "$SITE/"
rm -rf "$EXTRACT"

git add -A site
echo "NEW_BACKUP $NAME"
echo "DIFFSTAT"
if git diff --cached --quiet -- site; then
  echo "(site/ unchanged)"
else
  git diff --cached --stat=100 -- site | tail -n 40
  git commit -q -m "backup: $NAME" -m "Imported from Akeeba archive ${NAME}.${KIND}"
fi
echo "$NAME" >"$BACKUPS/.last-synced"

# Keep only the newest $KEEP downloaded sets.
ls -1dt "$BACKUPS"/*/ 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -rf
