# Joomla site agent over Matrix

This is a Docker container that runs the [pi coding agent](https://pi.dev) against a **live Joomla 6 site**. People in one Matrix room write requests such as *"change the footer text"* or *"make the menu font bigger"*. The agent then:

1. imports the newest Akeeba backup from FTP, if there is a new one, commits it and posts the diff
2. makes the change:
   - template, CSS and PHP edits in `site/`, uploaded over FTP
   - article and module text through the Joomla Web Services API
3. checks the live page and can post screenshots
4. commits every step to git, logs it in `HISTORY.md`, and replies in the request's thread

Deployment is autonomous: there is no approval step. The safety nets are:
- a PHP lint before upload
- a drift check, which refuses to overwrite files that changed on the live site
- JSON snapshots of content before every API change
- `!rollback`

```
Matrix room (E2EE) ──► bridge (Node, matrix-bot-sdk) ──► pi agent session (one per thread)
                         │  queue: one request at a time         │ tools: read/edit/write/bash
                         │  runs `just backup-sync` first        ▼
                         └──────────────────────────────► /work  (git)
                                                           ├─ site/               Joomla files (from backups)
                                                           ├─ backups/            Akeeba archives + SQL dumps (not in git)
                                                           ├─ content-snapshots/  API JSON before/after changes
                                                           ├─ HISTORY.md          request log (rotated into history/ every 100 kB)
                                                           ├─ SKILL.md            how the agent must work
                                                           ├─ skills/             reference skills (joomla-templates)
                                                           └─ justfile            the agent's commands
```

## Setup

1. **Akeeba Backup**
   - Use the **ZIP** or **JPA** archive format. Split archives are fine. Encrypted JPS is not supported.
   - Make sure the output directory is reachable over FTP.
   - Schedule backups however you like. The bot checks for a new one before each request, and `!backup` checks on demand.
2. **Joomla API token**
   - Enable the *Web Services* plugins and the *API Authentication – Token* plugin.
   - Create a token for a user allowed to edit content: *Users → (user) → Joomla API Token*.
3. **Matrix**
   - Create a bot account.
   - Invite it to **one** room; encrypted rooms are fine.
   - Put the room's ID or alias in `MATRIX_ROOM_ID`.
4. **Model.** Any OpenAI-compatible endpoint: Ollama, llama.cpp, vLLM or LM Studio. Use a model that is good at tool calling and has a large context window.
5. `cp .env.example .env`, then fill it in (every variable is documented there). Set `PUID`/`PGID` to your host user (`id -u`, `id -g`) so the files under `./data` belong to you.
6. Run `docker compose up -d --build`, then `docker compose logs -f`.

On first start, the container:
- initialises `/work` as a git repo
- writes pi's `models.json` for your model
- imports the newest backup
- checks that `site/templates/$JOOMLA_TEMPLATE` exists

## Using it

Write what you want in the room. Each request gets a thread. Progress lines (`▶ just deploy`) and the final answer appear in that thread, and the answer mentions you. To answer a question from the agent, reply **in the thread**.

| Command | |
|---|---|
| `!status` | current request, queue, last backup, last commits |
| `!queue` | pending requests |
| `!stop` | abort the running request |
| `!new` | in a thread: forget that thread's conversation (fresh pi session) |
| `!backup` | check FTP for a new backup now |
| `!history [n]` | last *n* HISTORY.md entries |
| `!rollback <sha>` | revert a commit and push the old files/content live |
| `!help` | |

Each thread is its own agent conversation: a new message in the room starts a fresh pi session, and replies in a thread continue that thread's session. Everyone allowed in the room shares one queue. Requests run strictly one after another. Each request is tagged with its sender in:
- the prompt
- `HISTORY.md`
- git commit trailers (`Requested-by:`)

## The agent's tools (`just --list` in `/work`)

| Area | Recipes |
|---|---|
| Backups | `backup-list`, `backup-sync [force]` |
| Files | `template-info`, `override-create <source>`, `lint`, `commit "msg"`, `deploy [sha]`, `drift <path>`, `pull <path>`, `rollback <sha>` |
| Content | `articles-find`, `article-get`, `article-update`, `modules-list`, `module-get`, `module-update`, `menu-items`, `api`, `content-restore` |
| Template styles | `template-styles`, `template-style-get <id>`, `template-style-update <id> <json>` (merges only the given params) |
| Checks | `check-live [path] [text]`, `screenshot [path] [mobile]`, `screenshot-before` / `screenshot-compare [path] [mobile]` (Before \| After side by side) |
| Log | `history "text"`, `log [n]` |

The scripts live in the image (`/opt/agent/scripts`). `justfile`, `SKILL.md`, `skills/` (reference skills such as `joomla-templates`), `AGENTS.md` and `.gitignore` in `/work` are refreshed from the image on every start. `HISTORY.md` is never overwritten; once it reaches 100 kB, the bridge moves it to `history/HISTORY-NNNN.md` before the next request and starts a new one.

### How a backup is imported

`backup-sync`:
1. lists the FTP backup directory
2. groups split parts into sets (`.j01…/.jpa`, `.z01…/.zip`)
3. takes the **newest** set and downloads only that one
4. if the newest set is younger than `BACKUP_MIN_AGE`, waits for a later check, because Akeeba may still be writing it
5. unpacks by extension:
   - `.jpa`: bundled `unjpa.py` (path-traversal safe)
   - `.zip`: 7-Zip
6. rsyncs into `site/`, excluding:
   - `configuration.php`
   - `installation/`
   - `cache/`, `tmp/`, logs
   - anything in `BACKUP_EXCLUDES`
7. commits the result as `backup: <name>`

The SQL dump is kept in `backups/<name>/sql/` and is not tracked in git.

### How a file deploy works

`deploy`:
1. runs `php -l` on every changed `.php` file
2. downloads the live copies of all files the commit touches, and refuses (exit 3, `DRIFT`) if any differs from the parent commit
3. uploads each file to `<name>.agent-upload`, then renames it over the original

Files deleted in git are deleted on the server only with `DEPLOY_DELETE=1`; rollbacks set it.

## Room IDs and upgrades

`MATRIX_ROOM_ID` accepts all three forms:
- room version 12+ IDs without a server part (`!abc…`). These are joined via `MATRIX_ROOM_VIA`, or by default via the bot's own server and the allowed users' servers.
- legacy `!abc:server` IDs
- `#alias:server`

If the room is upgraded, the bot follows the tombstone. For invite-only rooms it accepts the invite to the new room, which Element sends when upgrading. It remembers the new room in `/data/room.json`.

## Notes and limits

- **E2EE.** The bot's keys live in `/data/matrix/crypto`.
  - With `MATRIX_USER`/`MATRIX_PASSWORD`, the bot logs in once and keeps its device.
  - With `MATRIX_ACCESS_TOKEN`, losing `/data` means you need a **new** token (new device). The old device's keys cannot be recreated.
  - The bot's device is not cross-signed, so Element shows it as unverified.
- **Secrets.** The agent's shell can read the FTP password and Joomla token, because the scripts need them. Matrix credentials are removed from its environment. `configuration.php` is never imported, committed or uploaded. Treat the container as privileged.
- **Model quality matters.** Smaller local models may not follow `SKILL.md` reliably. Backup sync, queueing, logging, lint and the drift check are deliberately done by code, not by the model.
- **Image size.** With Chromium (`WITH_BROWSER=1`, the default) the image is about 2.4 GB. With `WITH_BROWSER=0` it is about 0.9 GB, but there is no `just screenshot`.
- **Git remote.** Set `GIT_REMOTE` to push the workspace after each request. SSH keys or credentials must be provided to the container, for example by mounting `~/.ssh`.

## Development

```
cd bridge && npm ci && npx tsc -p . --noEmit   # typecheck the bridge
docker build -t joomla-site-agent .            # full image
```
