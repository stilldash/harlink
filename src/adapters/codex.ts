import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { home } from "../paths.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { codexSession } from "./codex-ws.js";
import { openRollouts, rolloutMeta, rolloutState, threadName } from "./codex-rollout.js";
import { pidAlive } from "./util.js";

export const controlSocket = () =>
  process.env.CODEX_CONTROL_SOCKET || join(home(), ".codex", "app-server-control", "app-server-control.sock");
const codexBin = () => process.env.CODEX_BIN || "codex";

const mapStatus = (t?: string): PeerStatus =>
  t === "idle" ? "idle" : t === "active" ? "busy" : t === "notLoaded" ? "gone" : "unknown";

function toPeer(t: any): Peer {
  return {
    harness: "codex", id: t.id, name: t.name || t.preview?.slice(0, 40) || undefined,
    cwd: t.cwd ?? t.environments?.[0]?.cwd, status: mapStatus(t.status?.type),
    address: t.id, support: "verified",
  };
}

/** Interactive, top-level threads only: no sub-agents, no ephemeral exec runs. */
const interactive = (t: any) => t && !t.ephemeral && !t.parentThreadId && t.canAcceptDirectInput !== false;

export const codex: Adapter = {
  harness: "codex",
  support: "verified",
  // `codex queue` re-checks for an idle thread about every 10 s.
  confirmMs: 15000,
  async discover() {
    const daemon = await discoverDaemon();
    const seen = new Set(daemon.map(p => p.id));
    const standalone: Peer[] = [];
    for (const r of openRollouts()) {
      if (!r.id || seen.has(r.id)) continue;
      seen.add(r.id);
      const st = rolloutState(r.path);
      standalone.push({ harness: "codex", id: r.id, name: threadName(r.id), cwd: rolloutMeta(r.path).cwd, pid: r.pid,
        status: st.busy ? "busy" : "idle", address: r.path, support: "verified" });
    }
    return [...daemon, ...standalone];
  },
  async status(peer) {
    if (peer.pid) return pidAlive(peer.pid) ? (rolloutState(peer.address!).busy ? "busy" : "idle") : "gone";
    return daemonStatus(peer);
  },
  async turnStartedSince(peer, since) {
    if (peer.pid) { const st = rolloutState(peer.address!); return st.busy || st.lastStartMs >= since; }
    return daemonTurnStarted(peer, since);
  },
  deliver(peer, text) {
    return new Promise(resolve => {
      execFile(codexBin(), ["queue", "--thread", peer.id, "--message", text], { timeout: 30_000 }, (err, stdout, stderr) => {
        if (err) resolve({ ok: false, detail: `codex queue failed: ${(stderr || err.message).trim().slice(0, 300)}` });
        else resolve({ ok: true, detail: stdout.trim().slice(0, 200) || undefined });
      });
    });
  },
};

async function discoverDaemon(): Promise<Peer[]> {
  const sock = controlSocket();
  if (!existsSync(sock)) return [];
  try {
    return await codexSession(sock, async rpc => {
      const loaded = await rpc({ method: "thread/loaded/list" });
      const out: Peer[] = [];
      for (const id of loaded?.data ?? []) {
        const r = await rpc({ method: "thread/read", params: { threadId: id } }).catch(() => undefined);
        if (interactive(r?.thread)) out.push(toPeer(r.thread));
      }
      return out;
    });
  } catch { return []; }
}

async function daemonStatus(peer: Peer): Promise<PeerStatus> {
  try {
    return await codexSession(controlSocket(), async rpc => {
      const r = await rpc({ method: "thread/read", params: { threadId: peer.id } });
      return mapStatus(r?.thread?.status?.type);
    });
  } catch { return "unknown"; }
}

async function daemonTurnStarted(peer: Peer, since: number): Promise<boolean> {
  try {
    return await codexSession(controlSocket(), async rpc => {
      const t = (await rpc({ method: "thread/read", params: { threadId: peer.id } }))?.thread;
      return t?.status?.type === "active" || (t?.updatedAt ?? 0) * 1000 >= since;
    });
  } catch { return false; }
}
