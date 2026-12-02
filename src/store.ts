import { readdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ensureDir, sub } from "./paths.js";
import type { Message, PeerRef } from "./types.js";

const ALPHA = "0123456789abcdefghijklmnopqrstuvwxyz";

export function newId(prefix = "m_"): string {
  const b = randomBytes(10);
  return prefix + Array.from(b, x => ALPHA[x % 36]).join("");
}

export const peerKey = (r: Pick<PeerRef, "harness" | "id">) => `${r.harness}:${r.id}`;

/** Write JSON atomically (temp file + rename), owner-only. */
export function writeJson(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | undefined {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return undefined; }
}

const msgDir = () => ensureDir(sub("messages"));
const readFile = (ref: PeerRef) => join(ensureDir(sub("read")), `${peerKey(ref).replace(/[^\w.:-]/g, "_")}.json`);

export function saveMessage(m: Message): void {
  writeJson(join(msgDir(), `${m.id}.json`), m);
}

export function getMessage(id: string): Message | undefined {
  if (!/^m_[0-9a-z]+$/.test(id)) return undefined;
  return readJson<Message>(join(msgDir(), `${id}.json`));
}

export function allMessages(): Message[] {
  const dir = msgDir();
  const out: Message[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const m = readJson<Message>(join(dir, f));
    if (m) out.push(m);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function readSet(ref: PeerRef): Set<string> {
  return new Set(readJson<string[]>(readFile(ref)) ?? []);
}

export function listMessagesFor(ref: PeerRef, opts: { unreadOnly: boolean }): Message[] {
  const key = peerKey(ref);
  const seen = opts.unreadOnly ? readSet(ref) : new Set<string>();
  return allMessages().filter(m => peerKey(m.to) === key && !seen.has(m.id));
}

export function markRead(ref: PeerRef, ids: string[]): void {
  if (!ids.length) return;
  const s = readSet(ref);
  ids.forEach(i => s.add(i));
  writeJson(readFile(ref), [...s]);
}

export { existsSync };
