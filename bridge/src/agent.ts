import { mkdirSync } from "node:fs";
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

/** One shared, persistent pi session for the whole room. */
export class Agent {
  private session?: AgentSession;
  private modelRuntime?: ModelRuntime;
  private toolListener?: ToolListener;

  constructor(private cfg: Config) {}

  get busy() {
    return this.session?.isStreaming ?? false;
  }

  async init(fresh = false) {
    const agentDir = getAgentDir();
    const sessionDir = paths(this.cfg).sessions;
    mkdirSync(sessionDir, { recursive: true });

    this.modelRuntime ??= await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
    const { provider, model: modelId, thinking } = this.cfg.llm;
    const model = this.modelRuntime.getModel(provider, modelId);
    if (!model) {
      const available = (await this.modelRuntime.getAvailable()).map((m) => `${m.provider}/${m.id}`);
      throw new Error(`Model ${provider}/${modelId} not found. Available: ${available.join(", ") || "none"}`);
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: this.cfg.workDir,
      agentDir,
      // SKILL.md lives at the workspace root; load it explicitly (no project-trust prompt needed).
      additionalSkillPaths: [join(this.cfg.workDir, "SKILL.md")],
    });
    await resourceLoader.reload();

    this.session?.dispose();
    const { session } = await createAgentSession({
      cwd: this.cfg.workDir,
      agentDir,
      modelRuntime: this.modelRuntime,
      model,
      thinkingLevel: thinking as never,
      resourceLoader,
      sessionManager: fresh
        ? SessionManager.create(this.cfg.workDir, sessionDir)
        : SessionManager.continueRecent(this.cfg.workDir, sessionDir),
    });
    session.subscribe((e: any) => {
      if (e.type === "tool_execution_start") this.toolListener?.(e.toolName, e.args);
    });
    this.session = session;
  }

  async run(prompt: string, onTool?: ToolListener): Promise<RunResult> {
    if (!this.session) await this.init();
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

  async reset() {
    await this.abort();
    await this.init(true);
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
