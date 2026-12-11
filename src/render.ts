import { homedir } from "node:os";
import { handleOf } from "./core.js";
import { describe } from "./format.js";
import type { Message, Peer, PeerRef } from "./types.js";

const tilde = (p?: string) => (p && p.startsWith(homedir()) ? "~" + p.slice(homedir().length) : p ?? "");
const same = (a: PeerRef, b: PeerRef) => a.harness === b.harness && a.id === b.id;

export function renderPeers(peers: Peer[], self?: PeerRef): string {
  if (!peers.length) return "No live sessions found (Claude Code, Codex, pi, T3 Code, Antigravity).";
  const rows = peers.map(p => [handleOf(p) + (self && same(p, self) ? " (you)" : ""), p.status, p.name ?? "", tilde(p.cwd)]);
  const w = [0, 1, 2].map(i => Math.max(...rows.map(r => r[i].length)));
  return rows.map(r => r.map((c, i) => (i < 3 ? c.padEnd(w[i]) : c)).join("  ").trimEnd()).join("\n");
}

const ICON: Record<string, string> = { woke: "woke", queued: "queued", not_confirmed: "sent, not confirmed", stored: "stored", failed: "failed" };

export function renderReceipt(m: Message): string {
  const r = m.receipt;
  return `${ICON[r?.state ?? "stored"]}: ${describe(m.to)} [${handleOf(m.to)}], message ${m.id}${r?.detail ? `\n${r.detail}` : ""}`;
}

export function renderInbox(msgs: Message[]): string {
  if (!msgs.length) return "No new messages.";
  return msgs.map(m => `── ${m.id} from ${describe(m.from)} [${handleOf(m.from)}] at ${m.createdAt}${m.inReplyTo ? ` (reply to ${m.inReplyTo})` : ""}\n${m.body}`).join("\n\n");
}
