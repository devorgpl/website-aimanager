import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HEADER = "# HISTORY\n\nLog of requests received over Matrix, what the agent did, and the commits it made.\n";
/** HISTORY.md is moved to history/HISTORY-NNNN.md once it reaches this size. */
const ROTATE_BYTES = 100 * 1024;

export class History {
  readonly file: string;
  /** Rotated files, oldest first: history/HISTORY-0001.md, … */
  readonly archiveDir: string;
  constructor(workDir: string) {
    this.file = join(workDir, "HISTORY.md");
    this.archiveDir = join(workDir, "history");
    if (!existsSync(this.file)) writeFileSync(this.file, HEADER);
  }

  /** Paths to stage after writing: `git add` fails on a path that does not exist (history/ before the first rotation). */
  gitPaths(): string[] {
    return ["HISTORY.md", ...(existsSync(this.archiveDir) ? ["history"] : [])];
  }

  private archives(): string[] {
    if (!existsSync(this.archiveDir)) return [];
    return readdirSync(this.archiveDir)
      .filter((f) => /^HISTORY-\d+\.md$/.test(f))
      .sort()
      .map((f) => join(this.archiveDir, f));
  }

  /** Start a new HISTORY.md if the current one is full. Called only before a new entry, so a
   *  request and its result always stay in the same file. */
  private rotate() {
    if (!existsSync(this.file) || statSync(this.file).size < ROTATE_BYTES) return;
    mkdirSync(this.archiveDir, { recursive: true });
    const last = this.archives().at(-1)?.match(/HISTORY-(\d+)\.md$/)?.[1];
    const name = `HISTORY-${String(Number(last ?? 0) + 1).padStart(4, "0")}.md`;
    renameSync(this.file, join(this.archiveDir, name));
    writeFileSync(this.file, `${HEADER}\nOlder entries: [history/${name}](history/${name}) (and earlier files in \`history/\`).\n`);
  }

  private stamp() {
    return new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  }

  request(id: number, sender: string, text: string) {
    this.rotate();
    const quoted = text.trim().split("\n").map((l) => `> ${l}`).join("\n");
    appendFileSync(this.file, `\n## #${id} · ${this.stamp()} · ${sender}\n\n${quoted}\n`);
  }

  note(text: string) {
    this.rotate();
    appendFileSync(this.file, `\n- ${this.stamp()} — ${text.trim()}\n`);
  }

  outcome(id: number, status: string, commits: string[], reply: string) {
    const c = commits.length ? commits.map((l) => `  - \`${l}\``).join("\n") : "  - (none)";
    const r = reply.trim().slice(0, 1500).split("\n").map((l) => `> ${l}`).join("\n");
    appendFileSync(this.file, `\n**Result #${id}:** ${status}\n\n- Commits:\n${c}\n- Reply:\n\n${r}\n`);
  }

  /** The last n request entries, reaching into rotated files when HISTORY.md has fewer. */
  tail(entries = 3): string {
    const entriesOf = (f: string) => readFileSync(f, "utf8").split(/\n(?=## #)/).slice(1);
    let parts = entriesOf(this.file);
    for (const f of this.archives().reverse()) {
      if (parts.length >= entries) break;
      parts = [...entriesOf(f), ...parts];
    }
    return parts.slice(-entries).join("\n").trim();
  }
}
