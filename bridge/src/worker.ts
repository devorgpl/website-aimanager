import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MatrixClient } from "@vector-im/matrix-bot-sdk";
import type { Agent } from "./agent.js";
import { type Config, paths } from "./config.js";
import type { History } from "./history.js";
import { codeBlock, send, sendImage, type Target } from "./matrix.js";
import { git, just } from "./shell.js";

export interface Request {
  id: number;
  sender: string;
  text: string;
  target: Target;
}

interface QueueFile {
  nextId: number;
  current?: Request;
  pending: Request[];
}

/** Single FIFO queue shared by every user in the room: one change at a time. */
export class Worker {
  private state: QueueFile = { nextId: 1, pending: [] };
  private running = false;
  private lock: Promise<unknown> = Promise.resolve();
  private roomIdRef: () => string;

  constructor(
    private cfg: Config,
    private client: MatrixClient,
    private agent: Agent,
    private history: History,
    roomId: () => string,
  ) {
    this.roomIdRef = roomId;
  }

  get current() {
    return this.state.current;
  }
  get pending() {
    return this.state.pending;
  }

  private save() {
    writeFileSync(paths(this.cfg).queueState, JSON.stringify(this.state, null, 2));
  }

  /** Restore the queue after a restart. The request that was running is reported as interrupted. */
  async restore() {
    try {
      this.state = JSON.parse(readFileSync(paths(this.cfg).queueState, "utf8"));
    } catch {
      return;
    }
    const interrupted = this.state.current;
    this.state.current = undefined;
    this.save();
    if (interrupted) {
      this.history.note(`#${interrupted.id} interrupted by a restart`);
      await this.notify(
        interrupted.target,
        `⚠️ Request #${interrupted.id} was interrupted by a restart. Check \`!status\` — some steps may have run. Send it again if needed.`,
      ).catch(() => {});
    }
    if (this.state.pending.length) void this.drain();
  }

  /** Run fn while no request (or other exclusive task) is touching the workspace. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn);
    this.lock = next.catch(() => {});
    return next;
  }

  enqueue(sender: string, text: string, target: Target): Request {
    const req: Request = { id: this.state.nextId++, sender, text, target };
    this.state.pending.push(req);
    this.save();
    return req;
  }

  /** Routes a thread reply into the run that is waiting in that thread, if any. */
  async steerIfRunningIn(threadRoot: string, sender: string, text: string): Promise<boolean> {
    if (!this.state.current || this.state.current.target.threadRoot !== threadRoot) return false;
    return this.agent.steer(`[${sender}] ${text}`);
  }

  private notify(t: Target, md: string, mention = false) {
    return send(this.client, { ...t, roomId: this.roomIdRef() }, md, { notice: !mention, mention });
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.state.pending.length) {
        const req = this.state.pending.shift()!;
        this.state.current = req;
        this.save();
        await this.exclusive(() => this.process(req)).catch(async (err) => {
          console.error(`request #${req.id} failed`, err);
          await this.notify(req.target, `❌ #${req.id} failed: ${String(err?.message ?? err)}`, true).catch(() => {});
        });
        this.state.current = undefined;
        this.save();
      }
    } finally {
      this.running = false;
    }
  }

  private async process(req: Request) {
    const roomId = this.roomIdRef();
    const t = { ...req.target, roomId };
    const work = this.cfg.workDir;
    const typing = setInterval(() => this.client.setTyping(roomId, true, 30_000).catch(() => {}), 25_000);
    await this.client.setTyping(roomId, true, 30_000).catch(() => {});

    try {
      const runStart = Date.now();
      this.history.request(req.id, req.sender, req.text);
      const startSha = (await git(work, "rev-parse", "HEAD")).output.trim();

      // 1. Deterministic step, not left to the LLM: pull the newest Akeeba backup if there is one.
      await this.syncBackup(t);

      // 2. Hand over to pi. The sender is part of the prompt; REQUESTED_BY feeds the commit trailer.
      process.env.REQUESTED_BY = req.sender;
      process.env.REQUEST_ID = String(req.id);
      const prompt =
        `[${req.sender}] (request #${req.id})\n${req.text}\n\n` +
        `Follow SKILL.md. Reply in Markdown for a Matrix chat: short, with live URL(s), files/items changed and commit SHA(s).`;
      const result = await this.agent.run(req.target.threadRoot, prompt, (tool, args) => {
        const cmd = typeof args?.command === "string" ? args.command.trim() : "";
        const m = tool === "bash" ? cmd.match(/(?:^|[;&|]\s*)(just\s+[^\n;&|]{0,160})/) : null;
        if (m) void this.notify(t, `▶ \`${m[1]}\``).catch(() => {});
      });

      // 3. Report.
      const commits = (await git(work, "log", "--format=%h %s", `${startSha}..HEAD`)).output
        .trim()
        .split("\n")
        .filter(Boolean);
      let status = "done";
      let reply = result.text.trim() || "(no reply from the agent)";
      if (result.aborted) {
        status = "stopped";
        reply = `⏹ Stopped.\n\n${result.text}`.trim();
      } else if (result.error) {
        status = "error";
        reply = `❌ Agent error: ${result.error}\n\n${result.text}`.trim();
      }
      const dirty = (await git(work, "status", "--porcelain", "--", "site", "content-snapshots")).output.trim();
      if (dirty) reply += `\n\n⚠️ Uncommitted changes left in the workspace:\n${codeBlock(dirty, 800)}`;
      this.history.outcome(req.id, status, commits, reply);
      await git(work, "add", "-A", "--", ...this.history.gitPaths());
      await git(work, "commit", "-q", "-m", `history: #${req.id}`, "--trailer", `Requested-by: ${req.sender}`);
      if (process.env.GIT_REMOTE) {
        const p = await git(work, "push", "-q", "origin", "HEAD");
        if (p.code !== 0) console.error(`git push failed: ${p.output}`);
      }
      await this.notify(t, reply, true);
      await this.postScreenshots(t, runStart);
    } finally {
      clearInterval(typing);
      delete process.env.REQUESTED_BY;
      delete process.env.REQUEST_ID;
      await this.client.setTyping(roomId, false).catch(() => {});
    }
  }

  /** Post screenshots the agent took during the run (`just screenshot` writes to tmp/screenshots/). */
  private async postScreenshots(t: Target, since: number) {
    const dir = join(this.cfg.workDir, "tmp", "screenshots");
    mkdirSync(dir, { recursive: true });
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".png"))
      .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
      .filter((x) => x.m >= since)
      .sort((a, b) => a.m - b.m)
      .slice(-4);
    for (const { f } of files) {
      await sendImage(this.client, t, readFileSync(join(dir, f)), f).catch((err) =>
        console.error(`screenshot upload failed: ${f}`, err),
      );
    }
  }

  async syncBackup(t: Target, force = false) {
    const r = await just(this.cfg.workDir, "backup-sync", ...(force ? ["force"] : []));
    if (r.code !== 0) {
      await this.notify(t, `⚠️ Backup sync failed (continuing with the current \`site/\`):\n${codeBlock(r.output, 1500)}`);
      return false;
    }
    const m = r.output.match(/^NEW_BACKUP (.+)$/m);
    if (m) {
      const stat = r.output.split(/^DIFFSTAT$/m)[1]?.trim() || "(no file changes)";
      await this.notify(t, `📦 New backup **${m[1]}** imported and committed. Changes since last sync:\n${codeBlock(stat, 2500)}`);
    } else if (force) {
      await this.notify(t, "📦 No new backup on FTP.");
    }
    return true;
  }
}
