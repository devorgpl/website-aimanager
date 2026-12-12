import { join } from "node:path";

function req(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function opt(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

function list(name: string): string[] {
  return opt(name)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface Config {
  workDir: string;
  dataDir: string;
  matrix: {
    homeserver: string;
    accessToken: string;
    user: string;
    password: string;
    deviceName: string;
    roomId: string;
    roomVia: string[];
    allowedUsers: string[];
  };
  llm: { provider: string; model: string; thinking: string };
  joomlaUrl: string;
}

export function loadConfig(): Config {
  const accessToken = opt("MATRIX_ACCESS_TOKEN");
  const user = opt("MATRIX_USER");
  const password = opt("MATRIX_PASSWORD");
  if (!accessToken && !(user && password)) {
    throw new Error("Set MATRIX_ACCESS_TOKEN, or MATRIX_USER and MATRIX_PASSWORD");
  }
  const dataDir = opt("DATA_DIR", "/data");
  return {
    workDir: opt("WORK_DIR", "/work"),
    dataDir,
    matrix: {
      homeserver: req("MATRIX_HOMESERVER").replace(/\/+$/, ""),
      accessToken,
      user,
      password,
      deviceName: opt("MATRIX_DEVICE_NAME", "joomla-agent"),
      roomId: req("MATRIX_ROOM_ID"),
      roomVia: list("MATRIX_ROOM_VIA"),
      allowedUsers: list("MATRIX_ALLOWED_USERS"),
    },
    llm: {
      provider: opt("LLM_PROVIDER_ID", "local"),
      model: req("LLM_MODEL"),
      thinking: opt("LLM_THINKING", "off"),
    },
    joomlaUrl: req("JOOMLA_URL"),
  };
}

export const paths = (c: Config) => ({
  matrixStore: join(c.dataDir, "matrix", "sync.json"),
  matrixCrypto: join(c.dataDir, "matrix", "crypto"),
  matrixLogin: join(c.dataDir, "matrix", "login.json"),
  roomState: join(c.dataDir, "room.json"),
  queueState: join(c.dataDir, "queue.json"),
  sessions: join(c.dataDir, "pi", "sessions"),
  threadSessions: join(c.dataDir, "pi", "threads.json"),
});
