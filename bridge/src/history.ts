import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HEADER = "# HISTORY\n\nLog of requests received over Matrix, what the agent did, and the commits it made.\n";

export class History {
  readonly file: string;
  constructor(workDir: string) {
    this.file = join(workDir, "HISTORY.md");
    if (!existsSync(this.file)) writeFileSync(this.file, HEADER);
  }

  private stamp() {
    return new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  }

  request(id: number, sender: string, text: string) {
    const quoted = text.trim().split("\n").map((l) => `> ${l}`).join("\n");
    appendFileSync(this.file, `\n## #${id} · ${this.stamp()} · ${sender}\n\n${quoted}\n`);
  }

  note(text: string) {
    appendFileSync(this.file, `\n- ${this.stamp()} — ${text.trim()}\n`);
  }

  outcome(id: number, status: string, commits: string[], reply: string) {
    const c = commits.length ? commits.map((l) => `  - \`${l}\``).join("\n") : "  - (none)";
    const r = reply.trim().slice(0, 1500).split("\n").map((l) => `> ${l}`).join("\n");
    appendFileSync(this.file, `\n**Result #${id}:** ${status}\n\n- Commits:\n${c}\n- Reply:\n\n${r}\n`);
  }

  tail(entries = 3): string {
    const s = readFileSync(this.file, "utf8");
    const parts = s.split(/\n(?=## #)/);
    return parts.slice(-entries).join("\n").trim();
  }
}
