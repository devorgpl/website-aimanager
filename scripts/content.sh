#!/usr/bin/env bash
# Content changes through the Joomla API, with a git-tracked JSON snapshot before and after each write.
#   content.sh get <articles|modules> <id>
#   content.sh update <articles|modules> <id> <json-file>   (JSON body: only the fields to change)
#   content.sh restore <content-snapshots/...json>          (write a snapshot back)
#   content.sh find <query>                                 (search articles by title/text)
source "$(dirname "$0")/lib.sh"
cd "$WORK_DIR"
SNAP="$WORK_DIR/content-snapshots"
API="$SCRIPTS/api.sh"

endpoint() {
  case "$1" in
    articles|article) echo "content/articles/$2" ;;
    modules|module) echo "modules/site/$2" ;;
    *) die "type must be articles or modules" ;;
  esac
}
kind() { case "$1" in article|articles) echo articles ;; module|modules) echo modules ;; esac; }

snapshot() { # <type> <id> -> writes content-snapshots/<type>/<id>.json
  local t; t="$(kind "$1")"
  mkdir -p "$SNAP/$t"
  "$API" GET "$(endpoint "$1" "$2")" >"$SNAP/$t/$2.json.tmp"
  mv "$SNAP/$t/$2.json.tmp" "$SNAP/$t/$2.json"
  echo "$SNAP/$t/$2.json"
}

commit_snap() { # <file> <message>
  git add -- "$1"
  git diff --cached --quiet -- "$1" || git commit -q -m "$2" --trailer "Requested-by: ${REQUESTED_BY:-agent}"
}

cmd="${1:-}"; shift || true
case "$cmd" in
  get)
    f="$(snapshot "$1" "$2")"
    commit_snap "$f" "snapshot: $(kind "$1") $2"
    jq '.data.attributes' "$f"
    ;;
  update)
    t="$1" id="$2" body="$3"
    [[ -f "$body" ]] || die "JSON file $body not found"
    jq -e 'type == "object"' "$body" >/dev/null || die "$body must contain a JSON object"
    f="$(snapshot "$t" "$id")"
    commit_snap "$f" "snapshot: $(kind "$t") $id (before change)"
    "$API" PATCH "$(endpoint "$t" "$id")" "@$body" >/dev/null
    f="$(snapshot "$t" "$id")"
    commit_snap "$f" "change: $(kind "$t") $id ($(jq -r 'keys|join(", ")' "$body"))"
    echo "updated $(kind "$t") $id; commit $(git rev-parse --short HEAD)"
    jq '.data.attributes | {id, title, alias, state, published}' "$f" 2>/dev/null || true
    ;;
  restore)
    file="$1"
    [[ -f "$file" ]] || die "snapshot $file not found"
    t="$(basename "$(dirname "$file")")" id="$(basename "$file" .json)"
    case "$t" in
      articles) jq '.data.attributes | {title, alias, state, catid, language, metadesc, metakey, featured}
                    + {articletext: (.text // ((.introtext // "") + (if (.fulltext // "") != "" then "<hr id=\"system-readmore\">" + .fulltext else "" end)))}
                    | with_entries(select(.value != null))' "$file" >"$WORK_DIR/tmp/restore.json" ;;
      modules) jq '.data.attributes | {title, content, published, position, showtitle}
                    | with_entries(select(.value != null))' "$file" >"$WORK_DIR/tmp/restore.json" ;;
      *) die "unknown snapshot type $t" ;;
    esac
    "$API" PATCH "$(endpoint "$t" "$id")" "@$WORK_DIR/tmp/restore.json" >/dev/null
    rm -f "$WORK_DIR/tmp/restore.json"
    f="$(snapshot "$t" "$id")"
    commit_snap "$f" "content: restored $t $id"
    echo "restored $t $id from $file"
    ;;
  find)
    q="${1:?usage: just articles-find <query>}"
    "$API" GET "content/articles?filter%5Bsearch%5D=$(jq -rn --arg q "$q" '$q|@uri')&page%5Blimit%5D=20" \
      | jq -r '.data[]? | "\(.id)\t\(.attributes.state)\t\(.attributes.title)"'
    ;;
  *) die "usage: content.sh get|update|restore|find ..." ;;
esac
