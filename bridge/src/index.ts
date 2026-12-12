import { Agent } from "./agent.js";
import { Commands } from "./commands.js";
import { loadConfig } from "./config.js";
import { History } from "./history.js";
import { createClient, ensureRoom, saveRoom, send, serverOf, type Target, viaServers } from "./matrix.js";
import { Worker } from "./worker.js";

const cfg = loadConfig();
// The agent's shell inherits this environment; it never needs the Matrix credentials.
delete process.env.MATRIX_ACCESS_TOKEN;
delete process.env.MATRIX_PASSWORD;
const client = await createClient(cfg);
const history = new History(cfg.workDir);
const agent = new Agent(cfg);
await agent.init();

let roomId = "";
const worker = new Worker(cfg, client, agent, history, () => roomId);
const commands = new Commands(cfg, client, agent, worker, history);
const startedAt = Date.now();
const botUserId = await client.getUserId();
const allowed = new Set(cfg.matrix.allowedUsers);

/** Strip the quoted reply fallback ("> <@user> …" lines) that some clients still prepend. */
function stripReplyFallback(body: string): string {
  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].startsWith(">")) i++;
  if (i > 0 && lines[i] === "") i++;
  return lines.slice(i).join("\n").trim();
}

/** Replacement room announced by a tombstone that we could not join yet (it needs an invite). */
let pendingReplacement: { roomId: string; via: string[] } | undefined;

async function moveTo(newId: string, via: string[]) {
  const joinedId = await client.joinRoom(newId, via);
  saveRoom(cfg, joinedId);
  console.log(`room upgraded: ${roomId} -> ${joinedId}`);
  roomId = joinedId;
  pendingReplacement = undefined;
  await client.sendNotice(joinedId, "🔁 Room was upgraded; I moved here and keep working in this room.");
}

async function followTombstone(content: any, sender: string) {
  const replacement: string | undefined = content?.replacement_room;
  if (!replacement || replacement === roomId) return;
  const via = await viaServers(client, cfg, replacement, [serverOf(sender)].filter(Boolean) as string[]);
  try {
    await moveTo(replacement, via);
  } catch (err) {
    // Private rooms: wait for the invite to the new room (Element sends it when upgrading).
    pendingReplacement = { roomId: replacement, via };
    console.warn(`room upgraded to ${replacement}, waiting for an invite: ${(err as Error).message}`);
  }
}

client.on("room.invite", async (inviteRoomId: string) => {
  try {
    // Only ever join the configured room or its announced replacement (compared as opaque strings:
    // room version 12+ IDs have no :server part).
    if (inviteRoomId === roomId) await client.joinRoom(inviteRoomId, await viaServers(client, cfg, inviteRoomId));
    else if (pendingReplacement && inviteRoomId === pendingReplacement.roomId) await moveTo(inviteRoomId, pendingReplacement.via);
  } catch (err) {
    console.error(`failed to join ${inviteRoomId}`, err);
  }
});

client.on("room.event", async (evRoomId: string, ev: any) => {
  if (evRoomId !== roomId || ev?.type !== "m.room.tombstone" || ev.state_key !== "") return;
  await followTombstone(ev.content, ev.sender);
});

client.on("room.failed_decryption", (evRoomId: string, ev: any, err: Error) => {
  if (evRoomId === roomId) console.warn(`could not decrypt ${ev?.event_id} from ${ev?.sender}: ${err?.message}`);
});

client.on("room.message", async (evRoomId: string, ev: any) => {
  try {
    if (evRoomId !== roomId) return;
    const sender: string = ev?.sender;
    const content = ev?.content;
    if (!sender || sender === botUserId || !content) return;
    if ((ev.origin_server_ts ?? 0) < startedAt - 5_000) return; // no replays of old timeline
    if (content.msgtype !== "m.text") return;
    if (content["m.relates_to"]?.rel_type === "m.replace") return; // ignore edits
    if (allowed.size && !allowed.has(sender)) return;

    const text = stripReplyFallback(String(content.body ?? ""));
    if (!text) return;
    const rel = content["m.relates_to"];
    const threadRoot: string = rel?.rel_type === "m.thread" && rel.event_id ? rel.event_id : ev.event_id;
    const target: Target = { roomId, eventId: ev.event_id, threadRoot, sender };

    if (await commands.handle(text, sender, target)) return;

    // A reply in the thread of the request that is running goes to that run (e.g. answers to its question).
    if (threadRoot !== ev.event_id && (await worker.steerIfRunningIn(threadRoot, sender, text))) {
      await send(client, target, "↪ Passed to the running request.", { notice: true });
      return;
    }

    const req = worker.enqueue(sender, text, target);
    const ahead = worker.pending.length - 1 + (worker.current ? 1 : 0);
    await send(
      client,
      target,
      ahead > 0 ? `🕒 Queued as #${req.id} (${ahead} ahead).` : `👀 Working on #${req.id}…`,
      { notice: true },
    );
    void worker.drain();
  } catch (err) {
    console.error("message handler failed", err);
  }
});

try {
  await client.start();
} catch (err) {
  if (/One time key .* already exists|already exists/i.test(String((err as Error)?.message))) {
    console.error(
      "The E2EE keys in /data do not match this Matrix device (the /data volume was reset but the access token was reused).\n" +
        "Create a new access token (a new device) for the bot, or use MATRIX_USER/MATRIX_PASSWORD so the bridge logs in again.",
    );
    process.exit(1);
  }
  throw err;
}
roomId = await ensureRoom(client, cfg);
console.log(`bot ${botUserId} ready in room ${roomId}`);
// The room may have been upgraded while we were offline.
const tomb = await client.getRoomStateEventContent(roomId, "m.room.tombstone", "").catch(() => undefined);
if (tomb?.replacement_room) await followTombstone(tomb, String(tomb.sender ?? botUserId));
await worker.restore();

const shutdown = async (sig: string) => {
  console.log(`received ${sig}, stopping`);
  client.stop();
  await agent.abort().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
