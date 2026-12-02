import { execFileSync } from "node:child_process";
import { closeSync, openSync, readSync, fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../paths.js";

/**
 * Codex sessions started with --no-daemon (Orca does this) run their own app-server in
 * process and are invisible to the shared daemon. They still hold their rollout file open,
 * and `codex queue` still reaches them, so we find them through that file.
 */
export interface Rollout { pid: number; path: string; id: string }

const ROLLOUT = /\/sessions\/.*rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

export function openRollouts(): Rollout[] {
  const fake = process.env.CODEX_ROLLOUTS_FOR_TEST;
  if (fake !== undefined) return fake.split(",").filter(Boolean).map(s => { const [pid, path] = s.split("="); return { pid: +pid, path, id: ROLLOUT.exec(path)?.[1] ?? "" }; });
  let ps = "";
  try { ps = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }); } catch { return []; }
  const pids = ps.split("\n").map(l => /^\s*(\d+)\s+(\S+)(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m)
    .filter(m => /(^|\/)codex$/.test(m[2]) && !/\bapp-server\b/.test(m[3])).map(m => m[1]);
  if (!pids.length) return [];
  let out = "";
  try { out = execFileSync("lsof", ["-b", "-w", "-n", "-P", "-a", "-p", pids.join(","), "-Fpn"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }); } catch (e: any) { out = e?.stdout?.toString() ?? ""; }
  const res: Rollout[] = [];
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = +line.slice(1);
    else if (line.startsWith("n")) { const m = ROLLOUT.exec(line.slice(1)); if (m) res.push({ pid, path: line.slice(1), id: m[1] }); }
  }
  return res;
}

/** First line (session_meta) for the cwd. */
export function rolloutMeta(path: string): { cwd?: string } {
  try {
    const fd = openSync(path, "r"); const b = Buffer.alloc(64 * 1024); const n = readSync(fd, b, 0, b.length, 0); closeSync(fd);
    const first = b.subarray(0, n).toString().split("\n")[0];
    return { cwd: JSON.parse(first)?.payload?.cwd };
  } catch { return {}; }
}

/** Scan the tail for the last task_started / task_complete. */
export function rolloutState(path: string): { busy: boolean; lastStartMs: number } {
  try {
    const fd = openSync(path, "r"); const size = fstatSync(fd).size; const len = Math.min(size, 512 * 1024);
    const b = Buffer.alloc(len); readSync(fd, b, 0, len, size - len); closeSync(fd);
    let busy = false, lastStartMs = 0;
    for (const l of b.toString().split("\n")) {
      if (!l.includes('"task_')) continue;
      try {
        const d = JSON.parse(l); const t = d?.payload?.type;
        if (t === "task_started") { busy = true; lastStartMs = Date.parse(d.timestamp) || lastStartMs; }
        else if (t === "task_complete" || t === "turn_aborted") busy = false;
      } catch {}
    }
    return { busy, lastStartMs };
  } catch { return { busy: false, lastStartMs: 0 }; }
}

export function threadName(id: string): string | undefined {
  try {
    const lines = readFileSync(join(home(), ".codex", "session_index.jsonl"), "utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(id)) return JSON.parse(lines[i]).thread_name || undefined;
  } catch {}
  return undefined;
}
