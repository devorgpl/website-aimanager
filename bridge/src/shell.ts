import { spawn } from "node:child_process";

export interface ShellResult {
  code: number;
  output: string;
}

/** Run a command (no shell), capturing stdout+stderr together. */
export function run(cmd: string, args: string[], cwd: string, timeoutMs = 30 * 60_000): Promise<ShellResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const onData = (d: Buffer) => {
      output += d.toString();
      if (output.length > 200_000) output = output.slice(-100_000);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 127, output: output + String(err) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });
}

export const just = (cwd: string, ...args: string[]) => run("just", args, cwd);
export const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
