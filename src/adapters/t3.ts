import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../paths.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { pidAlive } from "./util.js";

/**
 * T3 Code runs Claude, Codex and pi as providers behind its own threads. Its CLI starts a
 * turn in any thread (`t3 thread send`), queueing it if the thread is busy.
 * Discovery reads the thread list from T3's state database (read-only); status and
 * delivery go through the CLI.
 */
const t3Home = () => process.env.T3CODE_HOME || join(home(), ".t3");
const t3Bin = () => process.env.T3_BIN || join(t3Home(), "bin", "t3");
const dbPath = () => join(t3Home(), "userdata", "statev2.sqlite");
const sqliteBin = () => process.env.T3_SQLITE_BIN || "sqlite3";
/** Threads touched within this window are listed as peers; older ones can still be addressed by id. */
const RECENT_HOURS = () => Number(process.env.T3_RECENT_HOURS || 24);

function serverRunning(): boolean {
  try { return pidAlive(JSON.parse(readFileSync(join(t3Home(), "userdata", "server-runtime.json"), "utf8")).pid); }
  catch { return false; }
}

function run(args: string[], timeout = 15_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise(resolve => execFile(t3Bin(), args, { timeout }, (e, out, err) => resolve({ ok: !e, out: String(out), err: String(err || e?.message || "") })));
}

const mapStatus = (s?: string): PeerStatus =>
  !s ? "unknown" : /^(starting|running|in_progress|active|waiting)/.test(s) ? "busy" : "idle";

async function show(id: string): Promise<any | undefined> {
  const r = await run(["thread", "show", id, "--json"]);
  try { return r.ok ? JSON.parse(r.out)?.thread : undefined; } catch { return undefined; }
}

/** runId returned by our last send to each thread, to confirm that exact run started. */
const sentRuns = new Map<string, string>();

export const t3: Adapter = {
  harness: "t3",
  support: "verified",
  confirmMs: 10_000,
  async discover() {
    if (!serverRunning() || !existsSync(dbPath())) return [];
    const since = new Date(Date.now() - RECENT_HOURS() * 3600_000).toISOString();
    const sql = `select t.thread_id as id, t.title as title, t.default_provider as provider, p.workspace_root as cwd
      from orchestration_v2_projection_threads t left join projection_projects p on p.project_id = t.project_id
      where t.archived_at is null and t.deleted_at is null and t.updated_at >= '${since}' order by t.updated_at desc`;
    let rows: any[] = [];
    try { rows = JSON.parse(execFileSync(sqliteBin(), ["-readonly", "-json", dbPath(), sql], { encoding: "utf8", timeout: 5000 }) || "[]"); }
    catch { return []; }
    const peers: Peer[] = [];
    for (const r of rows) {
      const t = await show(r.id);
      peers.push({ harness: "t3", id: r.id, name: [r.title, r.provider && `(${r.provider})`].filter(Boolean).join(" ") || undefined,
        cwd: t?.worktreePath || r.cwd || undefined, status: mapStatus(t?.status), address: r.id, support: "verified" });
    }
    return peers;
  },
  async status(peer) {
    if (!serverRunning()) return "gone";
    const t = await show(peer.id);
    return t ? mapStatus(t.status) : "unknown";
  },
  async deliver(peer, text) {
    const r = await run(["thread", "send", peer.id, text, "--json"], 30_000);
    if (!r.ok) return { ok: false, detail: `t3 thread send failed: ${(r.err || r.out).trim().slice(0, 300)}` };
    try { const j = JSON.parse(r.out); if (j.runId) sentRuns.set(peer.id, j.runId); return { ok: true, detail: j.status }; }
    catch { return { ok: true }; }
  },
  async turnStartedSince(peer, since) {
    const t = await show(peer.id);
    if (!t) return false;
    const runId = sentRuns.get(peer.id);
    if (runId && (t.activeRunId === runId || t.latestRunId === runId)) return true;
    return mapStatus(t.status) === "busy" && Date.parse(t.updatedAt) >= since;
  },
};

/** The T3 thread whose provider session has this native id (a pi or Claude session id), if any. */
export function t3ThreadFor(nativeId: string): string | undefined {
  if (!/^[0-9a-zA-Z-]{8,}$/.test(nativeId) || !existsSync(dbPath())) return undefined;
  const sql = `select thread_id from orchestration_v2_projection_provider_threads where payload_json like '%${nativeId}%' or provider_thread_id like '%${nativeId}%' limit 1`;
  try { return execFileSync(sqliteBin(), ["-readonly", dbPath(), sql], { encoding: "utf8", timeout: 5000 }).trim() || undefined; }
  catch { return undefined; }
}
