import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { home } from "../paths.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { codexSession } from "./codex-ws.js";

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
  async turnStartedSince(peer, since) {
    try {
      return await codexSession(controlSocket(), async rpc => {
        const t = (await rpc({ method: "thread/read", params: { threadId: peer.id } }))?.thread;
        return t?.status?.type === "active" || (t?.updatedAt ?? 0) * 1000 >= since;
      });
    } catch { return false; }
  },
  async discover() {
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
  },
  async status(peer) {
    try {
      return await codexSession(controlSocket(), async rpc => {
        const r = await rpc({ method: "thread/read", params: { threadId: peer.id } });
        return mapStatus(r?.thread?.status?.type);
      });
    } catch { return "unknown"; }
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
