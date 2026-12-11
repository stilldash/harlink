import { execFileSync } from "node:child_process";
import { ENV_PREFIX } from "./name.js";
import { readSession } from "./adapters/claude.js";
import { t3ThreadFor } from "./adapters/t3.js";
import { isT3App } from "./identity-t3.js";
export { isT3App };
import type { Harness, PeerRef } from "./types.js";

const HARNESSES: Harness[] = ["claude", "codex", "pi", "t3", "agy", "human"];


export function parseHandle(h: string): PeerRef | null {
  const m = /^([a-z][a-z0-9]*):(.+)$/.exec(h.trim());
  if (!m || !HARNESSES.includes(m[1] as Harness)) return null;
  return { harness: m[1] as Harness, id: m[2] };
}

/** Which harness a process command line belongs to, judged by the executable (or the script node runs). */
export function harnessOf(command: string): Exclude<Harness, "human"> | undefined {
  const words = command.trim().split(/\s+/);
  let exe = words[0] ?? "";
  // Paths with spaces (".../Application Support/...") split badly; fall back to scanning for a known basename.
  const base = (p: string) => p.split("/").pop() ?? "";
  if (/(^|\/)node$/.test(exe) && words[1]) exe = words[1];
  const b = base(exe);
  if (b === "claude" || /\/claude\.app\/Contents\/MacOS\/claude(\s|$)/.test(command)) return "claude";
  if (b === "codex" || /\/bin\/codex(\s|$)/.test(exe)) return "codex";
  if (b === "pi" || /pi-coding-agent\/dist\/cli\.js$/.test(exe)) return "pi";
  if (b === "agy" || /\/Antigravity\.app\/Contents\/Resources\/bin\/language_server(\s|$)/.test(command) || /(^|\s)--override_ide_name\s+antigravity(\s|$)/.test(command)) return "agy";
  return undefined;
}

export interface Proc { pid: number; command: string }

/** Ancestors of this process, nearest first (parent, grandparent, ...). */
export function processAncestors(start = process.ppid, max = 12): Proc[] {
  const out: Proc[] = [];
  let pid = start;
  for (let i = 0; i < max && pid > 1; i++) {
    let line = "";
    try { line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8" }).trim(); } catch { break; }
    const m = /^(\d+)\s+(.*)$/.exec(line);
    if (!m) break;
    out.push({ pid, command: m[2] });
    pid = parseInt(m[1]);
  }
  return out;
}

export interface SelfOpts {
  as?: string;
  /** MCP tools/call `_meta`. Codex puts the calling thread id here. */
  meta?: any;
  env?: NodeJS.ProcessEnv;
  ancestors?: () => Proc[];
  /** Map a provider session id to its T3 thread (tests inject this). */
  t3Lookup?: (nativeId: string) => string | undefined;
}

export async function resolveSelf(opts: SelfOpts = {}): Promise<PeerRef> {
  const env = opts.env ?? process.env;
  if (opts.as) {
    const r = parseHandle(opts.as);
    if (!r) throw new Error(`--as must look like harness:id, got "${opts.as}"`);
    return r;
  }
  const tid = opts.meta?.threadId ?? opts.meta?.["x-codex-turn-metadata"]?.thread_id;
  if (typeof tid === "string" && tid) return { harness: "codex", id: tid };
  const cid = opts.meta?.conversationId ?? opts.meta?.conversation_id ?? opts.meta?.["x-antigravity-conversation-id"];
  if (typeof cid === "string" && cid) return { harness: "agy", id: cid };

  const selfEnv = env[`${ENV_PREFIX}_SELF`] ? parseHandle(env[`${ENV_PREFIX}_SELF`]!) : null;
  const chain = (opts.ancestors ?? processAncestors)();
  for (const [i, p] of chain.entries()) {
    const h = harnessOf(p.command);
    if (!h) continue;
    // A provider that T3 Code started: T3 gives it the thread id. Only trusted when the
    // harness's own parent is the T3 app, because env leaks into anything started below.
    const underT3 = !!chain[i + 1] && isT3App(chain[i + 1].command);
    if (underT3 && env.T3CODE_THREAD_ID) return { harness: "t3", id: env.T3CODE_THREAD_ID };
    if (underT3 && h === "pi" && selfEnv?.harness === "pi") {
      const t = (opts.t3Lookup ?? t3ThreadFor)(selfEnv.id);
      if (t) return { harness: "t3", id: t };
    }
    if (h === "claude") {
      const s = readSession(p.pid);
      if (s?.sessionId) return { harness: "claude", id: s.sessionId, name: s.name?.replace(/^[○●◐◑◒◓•\s]+/u, "").trim() || undefined, cwd: s.cwd };
    }
    if (h === "codex" && env.CODEX_THREAD_ID) return { harness: "codex", id: env.CODEX_THREAD_ID };
    if (h === "pi" && selfEnv?.harness === "pi") return selfEnv;
    if (h === "agy" && env.ANTIGRAVITY_CONVERSATION_ID) return { harness: "agy", id: env.ANTIGRAVITY_CONVERSATION_ID };
    // Found the nearest harness but could not identify the session: stop rather than
    // mis-attribute to an outer harness whose env leaked in.
    return { harness: h, id: "unknown" };
  }
  if (selfEnv) return selfEnv;
  return { harness: "human", id: "cli" };
}
