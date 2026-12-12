import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import sdk from "@vector-im/matrix-bot-sdk";
import type { MatrixClient as MatrixClientT } from "@vector-im/matrix-bot-sdk";
import { marked } from "marked";
import { type Config, paths } from "./config.js";

const { MatrixClient, MatrixAuth, SimpleFsStorageProvider, RustSdkCryptoStorageProvider, LogService, LogLevel } = sdk;

LogService.setLevel(LogLevel.fromString(process.env.MATRIX_LOG_LEVEL || "WARN"));


function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writeJson(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

/**
 * Server name of a Matrix identifier, or undefined.
 * Works for user IDs (@u:server), aliases (#a:server) and legacy room IDs (!x:server).
 * Room version 12+ room IDs (`!<hash>`) have no server part, so this returns undefined
 * for them. Never use it to validate a room ID.
 */
export function serverOf(id: string): string | undefined {
  const i = id.indexOf(":");
  return i >= 0 ? id.slice(i + 1) : undefined;
}

export async function createClient(cfg: Config): Promise<MatrixClientT> {
  const p = paths(cfg);
  mkdirSync(p.matrixCrypto, { recursive: true });
  let token = cfg.matrix.accessToken;

  if (!token) {
    // user/password: log in once and reuse the token so the device (and its E2EE keys) stays the same.
    const saved = readJson<{ homeserver: string; user: string; accessToken: string }>(p.matrixLogin);
    if (saved && saved.homeserver === cfg.matrix.homeserver && saved.user === cfg.matrix.user) {
      token = saved.accessToken;
    } else {
      const auth = new MatrixAuth(cfg.matrix.homeserver);
      const tmp = await auth.passwordLogin(cfg.matrix.user, cfg.matrix.password, cfg.matrix.deviceName);
      token = tmp.accessToken;
      writeJson(p.matrixLogin, { homeserver: cfg.matrix.homeserver, user: cfg.matrix.user, accessToken: token });
    }
  }

  const storage = new SimpleFsStorageProvider(p.matrixStore);
  // 0 = StoreType.Sqlite (const enum in @matrix-org/matrix-sdk-crypto-nodejs)
  const crypto = new RustSdkCryptoStorageProvider(p.matrixCrypto, 0 as never);
  const client = new MatrixClient(cfg.matrix.homeserver, token, storage, crypto);
  avoid404s(client);
  return client;
}

/**
 * Keep the bot from producing HTTP 404s on the homeserver (security gates may ban clients
 * that cause many of them). The SDK and the bridge would otherwise probe for things that
 * often do not exist:
 *  - m.direct account data, read on every start for DM tracking (the bot does not use DMs;
 *    changes still arrive passively through /sync),
 *  - single state events such as m.room.encryption (unencrypted rooms) or m.room.tombstone.
 * State lookups are answered from the room's full state (one GET that returns 200); a missing
 * event becomes a local M_NOT_FOUND error, so callers behave exactly as before.
 */
function avoid404s(client: MatrixClientT) {
  const c = client as any;
  c.dms.update = async () => {};
  c.getRoomStateEventContent = async (roomId: string, type: string, stateKey: string) => {
    const state: any[] = await c.doRequest("GET", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`);
    const ev = state.find((e) => e?.type === type && (e?.state_key ?? "") === (stateKey ?? ""));
    if (!ev) {
      throw new sdk.MatrixError({ errcode: "M_NOT_FOUND", error: `no ${type} state event (checked locally)` }, 404, {});
    }
    return ev.content;
  };
}

interface RoomState {
  configured: string;
  current: string;
}

/**
 * Resolve MATRIX_ROOM_ID to a canonical room ID and make sure the bot is joined.
 * Accepts room version 12+ IDs without a server part, legacy `!id:server` IDs and `#alias:server`.
 * If the room was upgraded earlier (tombstone), the replacement stored in /data/room.json wins.
 */
export async function ensureRoom(client: MatrixClientT, cfg: Config): Promise<string> {
  const p = paths(cfg);
  const configured = cfg.matrix.roomId;
  const saved = readJson<RoomState>(p.roomState);
  let target = saved && saved.configured === configured ? saved.current : configured;

  const joined = new Set(await client.getJoinedRooms());
  if (target.startsWith("#")) {
    target = await client.resolveRoom(target);
  }
  if (!joined.has(target)) {
    const via = await viaServers(client, cfg, target);
    target = await client.joinRoom(target, via);
  }
  writeJson(p.roomState, { configured, current: target } satisfies RoomState);
  return target;
}

export async function viaServers(client: MatrixClientT, cfg: Config, roomId: string, extra: string[] = []) {
  if (cfg.matrix.roomVia.length) return [...new Set([...cfg.matrix.roomVia, ...extra])];
  const out = new Set<string>(extra);
  const fromId = serverOf(roomId);
  if (fromId) out.add(fromId);
  const own = serverOf(await client.getUserId());
  if (own) out.add(own);
  for (const u of cfg.matrix.allowedUsers) {
    const s = serverOf(u);
    if (s) out.add(s);
  }
  return [...out];
}

export function saveRoom(cfg: Config, current: string) {
  writeJson(paths(cfg).roomState, { configured: cfg.matrix.roomId, current } satisfies RoomState);
}

export interface Target {
  roomId: string;
  /** The event to reply to. */
  eventId: string;
  /** Thread root; replies go into this thread. */
  threadRoot: string;
  /** User to mention. */
  sender?: string;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Send Markdown as a threaded reply that mentions the requester. */
export async function send(
  client: MatrixClientT,
  t: Target,
  markdown: string,
  opts: { notice?: boolean; mention?: boolean } = {},
): Promise<string> {
  const mention = opts.mention && t.sender;
  const bodyText = mention ? `${t.sender}: ${markdown}` : markdown;
  let html = marked.parse(markdown, { async: false, gfm: true, breaks: true }) as string;
  if (mention) {
    const pill = `<a href="https://matrix.to/#/${encodeURIComponent(t.sender!)}">${escapeHtml(t.sender!)}</a>: `;
    html = html.startsWith("<p>") ? `<p>${pill}${html.slice(3)}` : pill + html;
  }
  const content: Record<string, unknown> = {
    msgtype: opts.notice ? "m.notice" : "m.text",
    body: bodyText,
    format: "org.matrix.custom.html",
    formatted_body: html,
    "m.mentions": mention ? { user_ids: [t.sender] } : {},
    "m.relates_to": {
      rel_type: "m.thread",
      event_id: t.threadRoot,
      is_falling_back: true,
      "m.in_reply_to": { event_id: t.eventId },
    },
  };
  return client.sendMessage(t.roomId, content);
}

export function codeBlock(s: string, max = 3500) {
  const trimmed = s.length > max ? `…\n${s.slice(-max)}` : s;
  return "```\n" + trimmed.replace(/```/g, "ˋˋˋ") + "\n```";
}

/** Upload a PNG into the thread. Encrypted rooms get an encrypted attachment. */
export async function sendImage(client: MatrixClientT, t: Target, png: Buffer, name: string): Promise<string> {
  const content: Record<string, unknown> = {
    msgtype: "m.image",
    body: name,
    info: { mimetype: "image/png", size: png.length },
    "m.relates_to": {
      rel_type: "m.thread",
      event_id: t.threadRoot,
      is_falling_back: true,
      "m.in_reply_to": { event_id: t.eventId },
    },
  };
  if (client.crypto && (await client.crypto.isRoomEncrypted(t.roomId))) {
    const enc = await client.crypto.encryptMedia(png);
    const url = await client.uploadContent(enc.buffer, "application/octet-stream");
    content.file = { ...enc.file, url };
  } else {
    content.url = await client.uploadContent(png, "image/png", name);
  }
  return client.sendMessage(t.roomId, content);
}
