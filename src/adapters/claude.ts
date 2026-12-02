import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../paths.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { pidAlive, socketLine } from "./util.js";

/** Claude Code publishes one JSON file per running session, keyed by pid. */
export const sessionsDir = () => process.env.CLAUDE_SESSIONS_DIR || join(home(), ".claude", "sessions");

interface SessionFile {
  pid: number; sessionId: string; cwd?: string; name?: string; status?: string;
  messagingSocketPath?: string; kind?: string; entrypoint?: string; statusUpdatedAt?: number;
}

export function readSession(pid: number): SessionFile | undefined {
  try { return JSON.parse(readFileSync(join(sessionsDir(), `${pid}.json`), "utf8")); } catch { return undefined; }
}

const cleanName = (n?: string) => n?.replace(/^[○●◐◑◒◓•\s]+/u, "").trim() || undefined;
const mapStatus = (s?: string): PeerStatus => (s === "idle" ? "idle" : s === "busy" ? "busy" : "unknown");

function toPeer(s: SessionFile): Peer {
  return {
    harness: "claude", id: s.sessionId, name: cleanName(s.name), cwd: s.cwd, pid: s.pid,
    status: mapStatus(s.status), address: s.messagingSocketPath, support: "verified",
  };
}

export const claude: Adapter = {
  harness: "claude",
  support: "verified",
  confirmMs: 8000,
  async turnStartedSince(peer, since) {
    const s = peer.pid ? readSession(peer.pid) : undefined;
    if (!s || s.sessionId !== peer.id) return false;
    return s.status === "busy" || (s.statusUpdatedAt ?? 0) >= since;
  },
  async discover() {
    let files: string[] = [];
    try { files = readdirSync(sessionsDir()).filter(f => /^\d+\.json$/.test(f)); } catch { return []; }
    const peers: Peer[] = [];
    for (const f of files) {
      const s = readSession(parseInt(f));
      if (!s?.sessionId || !s.messagingSocketPath) continue;
      if (!pidAlive(s.pid) || !existsSync(s.messagingSocketPath)) continue;
      peers.push(toPeer(s));
    }
    return peers;
  },
  async status(peer) {
    const s = peer.pid ? readSession(peer.pid) : undefined;
    if (!s || s.sessionId !== peer.id || !pidAlive(s.pid)) return "gone";
    return mapStatus(s.status);
  },
  async deliver(peer, text) {
    if (!peer.address) return { ok: false, detail: "session has no messaging socket" };
    const line = JSON.stringify({ type: "user", message: { role: "user", content: text } });
    try {
      await socketLine(peer.address, line);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, detail: `socket write failed: ${e.message}` };
    }
  },
};
