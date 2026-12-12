import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { type Config, paths } from "./config.js";

export interface RunResult {
  text: string;
  aborted: boolean;
  error?: string;
}

export type ToolListener = (toolName: string, args: any) => void;

/**
 * One persistent pi session per Matrix thread. Requests run one at a time, so only the session of the
 * thread being worked on is kept open; the thread root -> session file map lives in /data.
 */
export class Agent {
  private session?: AgentSession;
  /** Thread root of the open session. */
  private thread?: string;
  private modelRuntime?: ModelRuntime;
  private model?: any;
  private toolListener?: ToolListener;
  private threads: Record<string, string> = {};

  constructor(private cfg: Config) {
    try {
      this.threads = JSON.parse(readFileSync(paths(cfg).threadSessions, "utf8"));
    } catch {}
  }

  get busy() {
    return this.session?.isStreaming ?? false;
  }

  private saveThreads() {
    writeFileSync(paths(this.cfg).threadSessions, JSON.stringify(this.threads, null, 2));
  }

  /** Load the model runtime and check that the configured model exists. */
  async init() {
    const agentDir = getAgentDir();
    mkdirSync(paths(this.cfg).sessions, { recursive: true });

    this.modelRuntime ??= await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
    const { provider, model: modelId } = this.cfg.llm;
    const model = this.modelRuntime.getModel(provider, modelId);
    if (!model) {
      const available = (await this.modelRuntime.getAvailable()).map((m) => `${m.provider}/${m.id}`);
      throw new Error(`Model ${provider}/${modelId} not found. Available: ${available.join(", ") || "none"}`);
    }
    this.model = model;
  }

  /** Open the session of a thread: the one it used before, or a new one for a new thread. */
  private async openThread(threadRoot: string) {
    if (this.session && this.thread === threadRoot) return;
    if (!this.model) await this.init();
    const agentDir = getAgentDir();
    const sessionDir = paths(this.cfg).sessions;

    const resourceLoader = new DefaultResourceLoader({
      cwd: this.cfg.workDir,
      agentDir,
      // SKILL.md lives at the workspace root, reference skills in skills/; load them explicitly
      // (no project-trust prompt needed).
      additionalSkillPaths: [join(this.cfg.workDir, "SKILL.md"), join(this.cfg.workDir, "skills")],
    });
    await resourceLoader.reload();

    this.session?.dispose();
    this.session = undefined;
    this.thread = undefined;
    // A session file is written only once it has a message, so a mapped file may not exist.
    const known = this.threads[threadRoot];
    const sessionManager =
      known && existsSync(known)
        ? SessionManager.open(known, sessionDir)
        : SessionManager.create(this.cfg.workDir, sessionDir);
    const file = sessionManager.getSessionFile();
    if (file && file !== known) {
      this.threads[threadRoot] = file;
      this.saveThreads();
    }
    const { session } = await createAgentSession({
      cwd: this.cfg.workDir,
      agentDir,
      modelRuntime: this.modelRuntime,
      model: this.model,
      thinkingLevel: this.cfg.llm.thinking as never,
      resourceLoader,
      sessionManager,
    });
    session.subscribe((e: any) => {
      if (e.type === "tool_execution_start") this.toolListener?.(e.toolName, e.args);
    });
    this.session = session;
    this.thread = threadRoot;
  }

  async run(threadRoot: string, prompt: string, onTool?: ToolListener): Promise<RunResult> {
    await this.openThread(threadRoot);
    const s = this.session!;
    let aborted = false;
    // Only text produced during this run counts; getLastAssistantText() could return an older reply.
    let text = "";
    const unsub = s.subscribe((e: any) => {
      if (e.type === "agent_settled" && e.aborted) aborted = true;
      if (e.type === "message_end" && e.message?.role === "assistant") {
        const t = textOf(e.message.content);
        if (t.trim()) text = t;
      }
    });
    this.toolListener = onTool;
    try {
      await s.prompt(prompt);
      return { text, aborted };
    } catch (err) {
      return { text, aborted, error: String((err as Error)?.message ?? err) };
    } finally {
      this.toolListener = undefined;
      unsub();
    }
  }

  /** Add a message to the run in progress (e.g. an answer to the agent's question). */
  async steer(text: string): Promise<boolean> {
    if (!this.session?.isStreaming) return false;
    await this.session.steer(text);
    return true;
  }

  async abort() {
    await this.session?.abort();
  }

  /** Forget a thread's conversation: its next request starts a fresh session. */
  async reset(threadRoot: string) {
    if (this.thread === threadRoot) {
      await this.abort();
      this.session?.dispose();
      this.session = undefined;
      this.thread = undefined;
    }
    if (threadRoot in this.threads) {
      delete this.threads[threadRoot];
      this.saveThreads();
    }
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p: any) => p?.type === "text" && typeof p.text === "string")
    .map((p: any) => p.text)
    .join("");
}
