import type { MatrixClient } from "@vector-im/matrix-bot-sdk";
import type { Agent } from "./agent.js";
import type { Config } from "./config.js";
import type { History } from "./history.js";
import { codeBlock, send, type Target } from "./matrix.js";
import { git, just } from "./shell.js";
import type { Worker } from "./worker.js";

const HELP = `**Joomla agent** — write what you want changed on the site, e.g. *"change the footer text to …"* or *"make the header blue"*.

Commands:
- \`!status\` — current request, queue and last commits
- \`!queue\` — pending requests
- \`!stop\` — abort the request that is running
- \`!new\` — in a thread: forget that thread's conversation (each new thread starts fresh anyway)
- \`!backup\` — check FTP for a new Akeeba backup now
- \`!history [n]\` — last n entries of HISTORY.md
- \`!rollback <sha>\` — revert a commit and re-deploy its files
- \`!help\``;

export class Commands {
  constructor(
    private cfg: Config,
    private client: MatrixClient,
    private agent: Agent,
    private worker: Worker,
    private history: History,
  ) {}

  /** Returns true if the text was a command. */
  async handle(text: string, sender: string, t: Target): Promise<boolean> {
    const m = text.trim().match(/^!(\w+)\s*(.*)$/s);
    if (!m) return false;
    const [, cmd, arg] = m;
    const reply = (md: string) => send(this.client, { ...t, sender }, md, { notice: true });
    const work = this.cfg.workDir;

    switch (cmd.toLowerCase()) {
      case "help":
        await reply(HELP);
        return true;
      case "status": {
        const cur = this.worker.current;
        const log = (await git(work, "log", "-5", "--format=%h %ad %s", "--date=short")).output.trim();
        const last = (await git(work, "log", "-1", "--format=%s", "--grep=^backup:")).output.trim();
        await reply(
          [
            cur ? `🔧 Running: #${cur.id} from ${cur.sender}: _${cur.text.slice(0, 120)}_` : "💤 Idle",
            `📋 Queue: ${this.worker.pending.length}`,
            `📦 Last backup: ${last.replace(/^backup:\s*/, "") || "none yet"}`,
            `🌐 ${this.cfg.joomlaUrl}`,
            codeBlock(log, 1000),
          ].join("\n"),
        );
        return true;
      }
      case "queue": {
        const q = this.worker.pending;
        await reply(q.length ? q.map((r) => `- #${r.id} ${r.sender}: ${r.text.slice(0, 100)}`).join("\n") : "Queue is empty.");
        return true;
      }
      case "stop":
        if (!this.worker.current) {
          await reply("Nothing is running.");
        } else {
          this.history.note(`${sender} stopped #${this.worker.current.id}`);
          await this.agent.abort();
          await reply(`⏹ Stopping #${this.worker.current?.id ?? ""}…`);
        }
        return true;
      case "new":
        if (t.threadRoot === t.eventId) {
          await reply("Every new message outside a thread already starts a fresh agent session. Use `!new` inside a thread to forget its conversation.");
        } else if (this.worker.current?.target.threadRoot === t.threadRoot) {
          await reply("A request is running in this thread; `!stop` it first.");
        } else {
          await this.agent.reset(t.threadRoot);
          this.history.note(`${sender} reset the agent session of a thread`);
          await reply("🆕 This thread's next request starts a fresh agent session.");
        }
        return true;
      case "backup":
        if (this.worker.current) {
          await reply("A request is running; the backup is checked before the next one anyway.");
        } else {
          await this.worker.exclusive(() => this.worker.syncBackup({ ...t, sender }, true));
        }
        return true;
      case "history": {
        const n = Math.min(Math.max(parseInt(arg, 10) || 3, 1), 10);
        await reply(this.history.tail(n).slice(-3800));
        return true;
      }
      case "rollback": {
        const sha = arg.trim();
        if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
          await reply("Usage: `!rollback <commit sha>`");
        } else if (this.worker.current) {
          await reply("A request is running; `!stop` it first or wait.");
        } else {
          const r = await this.worker.exclusive(async () => {
            process.env.REQUESTED_BY = sender;
            const res = await just(work, "rollback", sha);
            delete process.env.REQUESTED_BY;
            this.history.note(`${sender} ran rollback ${sha}: ${res.code === 0 ? "ok" : "FAILED"}`);
            await git(work, "add", "-A", "--", ...this.history.gitPaths());
            await git(work, "commit", "-q", "-m", `history: rollback ${sha}`);
            return res;
          });
          await reply(`${r.code === 0 ? "↩️ Rolled back" : "❌ Rollback failed"} \`${sha}\`\n${codeBlock(r.output, 2500)}`);
        }
        return true;
      }
      default:
        return false;
    }
  }
}
