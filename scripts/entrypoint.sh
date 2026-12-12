#!/usr/bin/env bash
# Container start: check env, prepare the /work git workspace, configure pi for the local model, start the bridge.
set -euo pipefail
WORK_DIR="${WORK_DIR:-/work}"
DATA_DIR="${DATA_DIR:-/data}"
AGENT_HOME="${AGENT_HOME:-/opt/agent}"
export PI_CODING_AGENT_DIR="${PI_CODING_AGENT_DIR:-$DATA_DIR/pi}"

# Started as root: make the volumes writable for the runtime user, then drop privileges.
# Bind-mounted host folders that Docker created itself are owned by root, which the agent cannot write to.
if [[ "$(id -u)" == 0 ]]; then
  PUID="${PUID:-1000}" PGID="${PGID:-1000}"
  [[ "$PUID" =~ ^[0-9]+$ && "$PGID" =~ ^[0-9]+$ && "$PUID" != 0 ]] || { echo "PUID/PGID must be numeric and not 0"; exit 1; }
  mkdir -p "$WORK_DIR" "$DATA_DIR/home"
  for d in "$WORK_DIR" "$DATA_DIR"; do
    # Only touch what has the wrong owner (fast on restarts, even with a large site/).
    find "$d" \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown -h "$PUID:$PGID" {} +
  done
  export HOME="$DATA_DIR/home"
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups -- "$0" "$@"
fi
export HOME="${HOME:-$DATA_DIR/home}"
[[ -w "$HOME" ]] || export HOME="$DATA_DIR/home"
if [[ ! -w "$WORK_DIR" || ! -w "$DATA_DIR" ]]; then
  echo "ERROR: $WORK_DIR and $DATA_DIR must be writable by uid $(id -u). Start the container as root (default; it fixes"
  echo "ownership and drops to PUID/PGID), or run on the host: sudo chown -R $(id -u):$(id -g) <host folders>"
  exit 1
fi
mkdir -p "$HOME"

missing=()
for v in MATRIX_HOMESERVER MATRIX_ROOM_ID LLM_BASE_URL LLM_MODEL FTP_HOST FTP_USER FTP_PASSWORD \
         FTP_SITE_ROOT FTP_BACKUP_DIR JOOMLA_URL JOOMLA_API_TOKEN JOOMLA_TEMPLATE; do
  [[ -n "${!v:-}" ]] || missing+=("$v")
done
if [[ -z "${MATRIX_ACCESS_TOKEN:-}" && ( -z "${MATRIX_USER:-}" || -z "${MATRIX_PASSWORD:-}" ) ]]; then
  missing+=("MATRIX_ACCESS_TOKEN or MATRIX_USER+MATRIX_PASSWORD")
fi
if [[ ${#missing[@]} -gt 0 ]]; then
  printf 'missing environment variables:\n'; printf '  - %s\n' "${missing[@]}"; exit 1
fi
[[ "$JOOMLA_TEMPLATE" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo "JOOMLA_TEMPLATE must be a template directory name"; exit 1; }

mkdir -p "$WORK_DIR" "$DATA_DIR/matrix" "$PI_CODING_AGENT_DIR"

# --- workspace git repo -------------------------------------------------------
cd "$WORK_DIR"
git config --global --get-all safe.directory | grep -qx "$WORK_DIR" || git config --global --add safe.directory "$WORK_DIR"
[[ -d .git ]] || git init -q -b main
# Identity lives in the repo config so every process (bridge, pi, docker exec) commits the same way.
git config user.name "${GIT_AUTHOR_NAME:-Joomla Agent}"
git config user.email "${GIT_AUTHOR_EMAIL:-agent@localhost}"
mkdir -p site backups tmp content-snapshots

# Managed files follow the image; HISTORY.md is only created once.
for f in justfile SKILL.md AGENTS.md .gitignore; do
  cp "$AGENT_HOME/workspace-template/$f" "$WORK_DIR/$f"
done
rm -rf skills && cp -r "$AGENT_HOME/workspace-template/skills" skills
[[ -f HISTORY.md ]] || cp "$AGENT_HOME/workspace-template/HISTORY.md" HISTORY.md
git add -A justfile SKILL.md AGENTS.md .gitignore HISTORY.md skills
git diff --cached --quiet || git commit -q -m "workspace: update managed files"

if [[ -n "${GIT_REMOTE:-}" ]]; then
  git remote get-url origin >/dev/null 2>&1 && git remote set-url origin "$GIT_REMOTE" || git remote add origin "$GIT_REMOTE"
fi

# --- pi: local OpenAI-compatible model ------------------------------------------
jq -n \
  --arg base "$LLM_BASE_URL" --arg model "$LLM_MODEL" --arg name "${LLM_MODEL_NAME:-$LLM_MODEL}" \
  --arg key "$([[ -n "${LLM_API_KEY:-}" ]] && echo '$LLM_API_KEY' || echo 'local')" \
  --arg api "${LLM_API:-openai-completions}" \
  --argjson ctx "${LLM_CONTEXT_WINDOW:-32768}" --argjson max "${LLM_MAX_TOKENS:-8192}" \
  --argjson reasoning "${LLM_REASONING:-false}" --argjson images "${LLM_IMAGES:-false}" \
  '{providers: {(env.LLM_PROVIDER_ID // "local"): {
      name: "Local model", baseUrl: $base, api: $api, apiKey: $key,
      models: [{id: $model, name: $name, reasoning: $reasoning,
                input: (if $images then ["text","image"] else ["text"] end),
                contextWindow: $ctx, maxTokens: $max,
                cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}]}}}' \
  >"$PI_CODING_AGENT_DIR/models.json"

# --- first import ----------------------------------------------------------------
echo "checking FTP for a new Akeeba backup…"
just backup-sync || echo "WARNING: backup sync failed; continuing with the current site/"
if [[ -f site/index.php && ! -d "site/templates/$JOOMLA_TEMPLATE" ]]; then
  echo "ERROR: template '$JOOMLA_TEMPLATE' not found in site/templates/. Available:"
  ls -1 site/templates/ 2>/dev/null | sed 's/^/  - /'
  exit 1
fi
[[ -f site/index.php ]] || echo "WARNING: site/ is empty; the agent cannot edit files until a backup is imported"

# On a failed start (wrong room/alias, expired token, …) wait before exiting, so the restart
# policy does not hammer the homeserver with failing requests (security gates may ban that).
set +e
node "$AGENT_HOME/bridge/dist/index.js"
rc=$?
if [[ $rc -ne 0 ]]; then
  delay="${RESTART_DELAY:-300}"
  echo "bridge exited with code $rc; waiting ${delay}s before exiting (RESTART_DELAY)"
  sleep "$delay"
fi
exit $rc
