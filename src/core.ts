import { APP } from "./name.js";
import { ADAPTERS } from "./adapters/index.js";
import type { Adapter } from "./adapters/types.js";
import { checkWake, loadConfig, recordWake } from "./guards.js";
import { formatWake } from "./format.js";
import { parseHandle } from "./identity.js";
import { getMessage, listMessagesFor, markRead, newId, peerKey, saveMessage } from "./store.js";
import type { Message, Peer, PeerRef, Receipt, ReceiptState } from "./types.js";

export { formatWake } from "./format.js";

let adapters: Adapter[] = ADAPTERS;
/** Tests swap in fakes. */
export function setAdapters(a: Adapter[]): void { adapters = a; }
const adapterOf = (h: string) => adapters.find(a => a.harness === h);

export class UnknownPeer extends Error {}
export class AmbiguousPeer extends Error {
  constructor(query: string, public candidates: Peer[]) {
    super(`"${query}" matches several sessions: ${candidates.map(p => `${handleOf(p)}${p.name ? ` "${p.name}"` : ""}${p.cwd ? ` (${p.cwd})` : ""}`).join(", ")}. Use one of these handles.`);
  }
}

/** Short handle: the id's last 8 characters (Codex ids are time-ordered, so their prefixes collide). */
export const handleOf = (p: PeerRef) => `${p.harness}:${p.id.length > 8 ? p.id.slice(-8) : p.id}`;
const same = (a: PeerRef, b: PeerRef) => a.harness === b.harness && a.id === b.id;
const base = (p?: string) => p?.split("/").filter(Boolean).pop()?.toLowerCase();

export async function listPeers(): Promise<Peer[]> {
  const lists = await Promise.all(adapters.map(a => a.discover().catch(() => [] as Peer[])));
  return lists.flat();
}

/** Handle (harness:idprefix), bare id prefix, exact name, cwd folder name, then name substring. */
export function resolvePeer(query: string, peers: Peer[]): Peer {
  const q = query.trim();
  const pick = (c: Peer[]) => { if (c.length === 1) return c[0]; if (c.length > 1) throw new AmbiguousPeer(q, c); return undefined; };
  const h = parseHandle(q);
  if (h) {
    const r = pick(peers.filter(p => p.harness === h.harness && (p.id.startsWith(h.id) || p.id.endsWith(h.id))));
    if (r) return r;
    throw new UnknownPeer(`No live session matches "${q}". Call peers to see who is running.`);
  }
  const lq = q.toLowerCase();
  const tries: ((p: Peer) => boolean)[] = [
    p => q.length >= 4 && (p.id.startsWith(q) || p.id.endsWith(q)),
    p => p.name?.toLowerCase() === lq,
    p => base(p.cwd) === lq,
    p => !!p.name && p.name.toLowerCase().includes(lq),
  ];
  for (const t of tries) { const r = pick(peers.filter(t)); if (r) return r; }
  throw new UnknownPeer(`No live session matches "${q}". Call peers to see who is running.`);
}

const receipt = (state: ReceiptState, detail?: string): Receipt => ({ state, detail, at: new Date().toISOString() });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const HINTS: Record<string, string> = {
  claude: "Delivered to the session's socket, but no turn started. If that session runs in bypass-permissions mode or has crossSessionInbound set to \"hold\", Claude holds messages from other processes (the desktop app cannot show the approval dialog). Set crossSessionInbound to \"accept\" to allow them. The message is also in its inbox.",
  codex: "Queued with codex, but no turn started yet. Codex starts queued messages when the thread is idle; check the thread.",
  t3: "Sent to T3 Code, but the thread did not start a run. Check the thread in T3.",
  pi: "Delivered to the pi extension, but no turn started. The model call may have failed.",
  agy: "Delivered to Antigravity, but no turn started. Check that the harlink sidecar is enabled in ~/.gemini/config/config.json and Antigravity App is running. The message is also in its inbox.",
};

export interface SendOpts { wake?: boolean; inReplyTo?: string; hop?: number }

export async function send(self: PeerRef, to: string | PeerRef, body: string, opts: SendOpts = {}): Promise<Message> {
  if (self.id === "unknown") {
    if (self.harness === "agy") {
      throw new Error(`Could not tell which agy session you are. Run \`${APP}\` from your shell (where ANTIGRAVITY_CONVERSATION_ID is set), or pass --as agy:<id>.`);
    }
    throw new Error(`Could not tell which ${self.harness} session you are. Run through the MCP tools, or pass --as harness:id.`);
  }
  if (!body.trim()) throw new Error("Message is empty.");
  const peers = await listPeers();
  let target: Peer | undefined;
  let ref: PeerRef;
  if (typeof to === "string") { target = resolvePeer(to, peers); ref = target; }
  else { ref = to; target = peers.find(p => same(p, to)); }
  if (same(ref, self)) throw new Error("You can't send to yourself. Pick another session (call peers).");
  const me = !self.name || !self.cwd ? peers.find(p => same(p, self)) : undefined;
  const from: PeerRef = me
    ? { harness: self.harness, id: self.id, name: self.name ?? me.name, cwd: self.cwd ?? me.cwd }
    : self;
  const cfg = loadConfig();
  const m: Message = {
    id: newId(), from, to: { harness: ref.harness, id: ref.id, name: ref.name, cwd: ref.cwd },
    body, hop: opts.hop ?? 1, inReplyTo: opts.inReplyTo, createdAt: new Date().toISOString(), wake: opts.wake !== false,
  };
  const finish = (r: Receipt) => { m.receipt = r; saveMessage(m); return m; };
  saveMessage(m);
  if (!m.wake) return finish(receipt("stored", "Stored without waking (wake: false)."));
  if (ref.harness === "human") return finish(receipt("stored", "Stored for the command-line inbox."));
  const adapter = adapterOf(ref.harness);
  if (!target || !adapter) return finish(receipt("stored", "That session is not running now. Stored in its inbox."));
  const g = checkWake(self, ref, body, m.hop);
  if (!g.allow) return finish(receipt("stored", g.reason));

  const wasIdle = target.status === "idle";
  const since = Date.now() - 1000;
  const d = await adapter.deliver(target, formatWake(m, cfg.maxHops, cfg.inlineBodyLimit));
  if (!d.ok) return finish(receipt("failed", `${d.detail ?? "delivery failed"}. Stored in its inbox.`));
  recordWake(self, ref, body);
  if (!wasIdle) return finish(receipt("queued", "The session is busy; it gets the message when its current turn allows (also in its inbox)."));
  const deadline = Date.now() + adapter.confirmMs;
  while (Date.now() < deadline) {
    if (await adapter.turnStartedSince(target, since).catch(() => false)) return finish(receipt("woke", "The idle session started a turn."));
    await sleep(Math.min(400, adapter.confirmMs / 4));
  }
  return finish(receipt("not_confirmed", HINTS[ref.harness]));
}

export function inbox(self: PeerRef, opts: { all?: boolean } = {}): Message[] {
  const msgs = listMessagesFor(self, { unreadOnly: !opts.all });
  markRead(self, msgs.map(m => m.id));
  return msgs;
}

export async function reply(self: PeerRef, id: string, body: string, opts: { wake?: boolean } = {}): Promise<Message> {
  const orig = getMessage(id);
  if (!orig) throw new Error(`No message with id ${id}.`);
  if (peerKey(orig.to) !== peerKey(self)) throw new Error(`Message ${id} was not addressed to you.`);
  return send(self, orig.from, body, { wake: opts.wake, inReplyTo: orig.id, hop: orig.hop + 1 });
}
