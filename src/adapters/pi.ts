import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { sub } from "../paths.js";
import { readJson } from "../store.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { pidAlive, socketLine } from "./util.js";

/** Our pi extension writes one registry file per live session here. */
export const piRegistryDir = () => sub("peers", "pi");

export interface PiRegistry { id: string; pid: number; cwd?: string; name?: string; socket: string; status?: string; lastTurnAt?: number }

const mapStatus = (s?: string): PeerStatus => (s === "idle" ? "idle" : s === "busy" ? "busy" : "unknown");

function read(id: string): PiRegistry | undefined {
  return readJson<PiRegistry>(join(piRegistryDir(), `${id}.json`));
}

export const pi: Adapter = {
  harness: "pi",
  support: "verified",
  confirmMs: 5000,
  async turnStartedSince(peer, since) {
    const r = read(peer.id);
    return !!r && (r.status === "busy" || (r.lastTurnAt ?? 0) >= since);
  },
  async discover() {
    let files: string[] = [];
    try { files = readdirSync(piRegistryDir()).filter(f => f.endsWith(".json")); } catch { return []; }
    const out: Peer[] = [];
    for (const f of files) {
      const r = readJson<PiRegistry>(join(piRegistryDir(), f));
      if (!r) continue;
      if (!pidAlive(r.pid) || !existsSync(r.socket)) {
        try { unlinkSync(join(piRegistryDir(), f)); } catch {}
        continue;
      }
      out.push({ harness: "pi", id: r.id, name: r.name, cwd: r.cwd, pid: r.pid, status: mapStatus(r.status), address: r.socket, support: "verified" });
    }
    return out;
  },
  async status(peer) {
    const r = read(peer.id);
    if (!r || !pidAlive(r.pid)) return "gone";
    return mapStatus(r.status);
  },
  async deliver(peer, text) {
    if (!peer.address) return { ok: false, detail: "pi session has no socket" };
    try {
      const reply = await socketLine(peer.address, JSON.stringify({ text }), { expectReply: true });
      const r = reply ? JSON.parse(reply) : undefined;
      return r?.ok ? { ok: true } : { ok: false, detail: r?.error ?? "pi extension did not acknowledge" };
    } catch (e: any) {
      return { ok: false, detail: `pi socket failed: ${e.message}` };
    }
  },
};
