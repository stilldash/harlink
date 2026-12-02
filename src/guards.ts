import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { ensureDir, sub } from "./paths.js";
import { readJson, peerKey } from "./store.js";
import type { PeerRef } from "./types.js";

export interface Config {
  maxHops: number;
  receiverWakesPerHour: number;
  pairWakesPer5Min: number;
  duplicateWindowSec: number;
  inlineBodyLimit: number;
  confirmTimeoutMs: number;
}

export const DEFAULTS: Config = {
  maxHops: 6,
  receiverWakesPerHour: 20,
  pairWakesPer5Min: 5,
  duplicateWindowSec: 60,
  inlineBodyLimit: 16 * 1024,
  confirmTimeoutMs: 8000,
};

export function loadConfig(): Config {
  return { ...DEFAULTS, ...(readJson<Partial<Config>>(sub("config.json")) ?? {}) };
}

interface WakeRec { t: number; from: string; to: string; agent: boolean; h: string }

const logPath = () => `${ensureDir(sub("guards"))}/wakes.jsonl`;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const HOUR = 3_600_000;

function load(now: number): WakeRec[] {
  let lines: string[] = [];
  try { lines = readFileSync(logPath(), "utf8").split("\n"); } catch { return []; }
  return lines.filter(Boolean).map(l => { try { return JSON.parse(l) as WakeRec; } catch { return undefined; } })
    .filter((r): r is WakeRec => !!r && now - r.t < HOUR);
}

export function checkWake(from: PeerRef, to: PeerRef, body: string, hop: number, now = Date.now()): { allow: boolean; reason?: string } {
  const c = loadConfig();
  if (hop > c.maxHops) return { allow: false, reason: `hop limit reached (${hop}/${c.maxHops}): stored without waking to stop a reply loop` };
  const recs = load(now);
  const f = peerKey(from), t = peerKey(to), h = hash(body);
  if (recs.some(r => r.to === t && r.h === h && now - r.t < c.duplicateWindowSec * 1000))
    return { allow: false, reason: `duplicate of a message sent to this session in the last ${c.duplicateWindowSec}s` };
  if (from.harness === "human") return { allow: true };
  if (recs.filter(r => r.from === f && r.to === t && now - r.t < 5 * 60_000).length >= c.pairWakesPer5Min)
    return { allow: false, reason: `pair budget reached (${c.pairWakesPer5Min} wakes per 5 min from this sender): stored without waking` };
  if (recs.filter(r => r.to === t && r.agent).length >= c.receiverWakesPerHour)
    return { allow: false, reason: `receiver budget reached (${c.receiverWakesPerHour} agent wakes per hour): stored without waking` };
  return { allow: true };
}

export function recordWake(from: PeerRef, to: PeerRef, body: string, now = Date.now()): void {
  const rec: WakeRec = { t: now, from: peerKey(from), to: peerKey(to), agent: from.harness !== "human", h: hash(body) };
  const p = logPath();
  appendFileSync(p, JSON.stringify(rec) + "\n", { mode: 0o600 });
  // Keep the log small: rewrite with only the last hour when it grows.
  const recs = load(now);
  if (recs.length > 500) writeFileSync(p, recs.map(r => JSON.stringify(r)).join("\n") + "\n", { mode: 0o600 });
}
