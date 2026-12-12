#!/usr/bin/env bash
# Copy a core layout into the template's html/ folder as an override, commit the unchanged copy and
# deploy it (it renders exactly like the layout in use now), so the next commit shows only the real edit
# and git matches the live site.
#   override.sh <source>
# <source> is one of:
#   com_content/article            all layouts of a component view   -> html/com_content/article/
#   com_content/article/default    one layout (.php optional)         -> html/com_content/article/default.php
#   mod_menu  |  mod_menu/default  module layouts                     -> html/mod_menu/
#   plg_content_vote/rating        plugin layouts (plg_<group>_<name>) -> html/plg_content_vote/
#   layouts/joomla/content/info_block                                 -> html/layouts/joomla/content/info_block.php
#   com_content | mod_menu | layouts/joomla/content                   list what can be overridden
# If the template is a child template and its parent already overrides the layout, the parent's
# version is copied, since that is what the site shows now.
source "$(dirname "$0")/lib.sh"
need JOOMLA_TEMPLATE
cd "$SITE"
SRC="${1:?usage: just override-create <com_x/view[/layout] | mod_x[/layout] | plg_group_name[/layout] | layouts/...>}"
SRC="${SRC#/}"; SRC="${SRC%/}"; SRC="${SRC%.php}"
TPL="templates/$JOOMLA_TEMPLATE"
[[ -d "$TPL" ]] || die "template folder site/$TPL not found"
[[ "$SRC" != *..* ]] || die "invalid source $SRC"

parent="$(sed -n 's:.*<parent>\s*\([^<]*\)\s*</parent>.*:\1:p' "$TPL/templateDetails.xml" 2>/dev/null | head -1)"

# core_dir = folder with the core layouts; rel = path under html/; one = single layout name or empty
one=""
case "$SRC" in
  layouts/*)
    rel="${SRC}"
    if [[ -f "$SRC.php" ]]; then core_dir="$(dirname "$SRC")"; one="$(basename "$SRC")"; rel="$(dirname "$SRC")"
    elif [[ -d "$SRC" ]]; then echo "Layouts in $SRC:"; find "$SRC" -name '*.php' | sed 's/\.php$//' | sort; exit 0
    else die "no core layout $SRC.php"; fi
    ;;
  com_*)
    ext="${SRC%%/*}" rest="${SRC#*/}"
    [[ "$SRC" == */* ]] || { echo "Views of $ext (use $ext/<view>):"; ls "components/$ext/tmpl" 2>/dev/null || die "no components/$ext/tmpl"; exit 0; }
    view="${rest%%/*}"
    [[ "$rest" == */* ]] && one="${rest#*/}"
    core_dir="components/$ext/tmpl/$view"; rel="$ext/$view"
    ;;
  mod_*)
    ext="${SRC%%/*}"
    [[ "$SRC" == */* ]] && one="${SRC#*/}"
    core_dir="modules/$ext/tmpl"; rel="$ext"
    ;;
  plg_*)
    ext="${SRC%%/*}"; IFS=_ read -r _ group name <<<"$ext"
    [[ -n "$group" && -n "$name" ]] || die "plugin source must look like plg_<group>_<name>"
    [[ "$SRC" == */* ]] && one="${SRC#*/}"
    core_dir="plugins/$group/$name/tmpl"; rel="$ext"
    ;;
  *) die "unknown source $SRC (expected com_*, mod_*, plg_* or layouts/...)" ;;
esac
[[ -d "$core_dir" ]] || die "no core layouts in site/$core_dir"

if [[ -n "$one" ]]; then
  files=("$one.php")
  [[ -f "$core_dir/$one.php" ]] || { echo "No layout $one in $core_dir. Available:"; ls "$core_dir"; exit 1; }
  # Sub-layouts (default_item.php for default.php) belong to the same layout.
  for f in "$core_dir/${one}"_*.php; do [[ -f "$f" ]] && files+=("$(basename "$f")"); done
else
  mapfile -t files < <(cd "$core_dir" && find . -maxdepth 1 -name '*.php' -printf '%f\n' | sort)
fi

dest="$TPL/html/$rel"
mkdir -p "$dest"
copied=()
for f in "${files[@]}"; do
  if [[ -e "$dest/$f" ]]; then echo "exists, kept: site/$dest/$f"; continue; fi
  from="$core_dir/$f"
  [[ -n "$parent" && -f "templates/$parent/html/$rel/$f" ]] && from="templates/$parent/html/$rel/$f"
  cp "$from" "$dest/$f"
  copied+=("$dest/$f")
  echo "copied site/$from -> site/$dest/$f"
done
[[ ${#copied[@]} -gt 0 ]] || { echo "nothing copied; edit the existing override(s) above"; exit 0; }

cd "$WORK_DIR"
git add -- "${copied[@]/#/site/}"
git commit -q -m "override: copy $SRC into $JOOMLA_TEMPLATE${REQUEST_ID:+ (#$REQUEST_ID)}" --trailer "Requested-by: ${REQUESTED_BY:-agent}"
sha="$(git rev-parse --short HEAD)"
echo "committed $sha (unchanged copy); deploying it:"
"$SCRIPTS/deploy.sh" "$sha"
echo "Now edit the override(s), then lint, commit and deploy as usual. To undo the override entirely: just rollback $sha"
