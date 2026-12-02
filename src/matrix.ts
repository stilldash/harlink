import { APP } from "./name.js";
import { handleOf, listPeers, resolvePeer, send, setAdapters } from "./core.js";
import { allMessages } from "./store.js";
import { adapterFor } from "./adapters/index.js";
import type { Message, Peer } from "./types.js";

export interface MatrixRow { sender: string; receiver: string; mode: "agent-driven" | "direct"; result: "woke" | "failed"; detail: string; seconds: number }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const HUMAN = { harness: "human" as const, id: "matrix" };

async function waitIdle(p: Peer, ms: number): Promise<boolean> {
  const a = adapterFor(p.harness);
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await a?.status(p)) === "idle") return true; await sleep(1000); }
  return false;
}

async function waitFor<T>(fn: () => T | undefined, ms: number): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(1000); }
  return undefined;
}

/**
 * For each ordered pair (sender Y, receiver X): ask Y through a wake to `send` a token to X
 * with its own tools, then check the stored message came from Y and woke X. If Y does not act
 * (no tools loaded, model offline, refuses), fall back to a direct send labelled as Y.
 */
export async function runMatrix(o: { peers?: string[]; direct?: boolean; agentTimeoutMs?: number; log?: (s: string) => void }): Promise<{ ok: boolean; rows: MatrixRow[]; markdown: string }> {
  const log = o.log ?? (() => {});
  if (!o.peers?.length) throw new Error(`matrix needs --peers h1,h2,... (one test session per harness). It wakes those sessions with test messages, so pass sessions you started for this.`);
  const live = await listPeers();
  const peers = o.peers.map(q => resolvePeer(q, live));
  const rows: MatrixRow[] = [];
  for (const y of peers) for (const x of peers) {
    if (y === x) continue;
    const pair = `${handleOf(y)} → ${handleOf(x)}`;
    log(`\n${pair}`);
    if (!(await waitIdle(x, 120_000))) { rows.push({ sender: handleOf(y), receiver: handleOf(x), mode: "direct", result: "failed", detail: "receiver never became idle", seconds: 0 }); continue; }
    const token = `matrix-${Math.random().toString(36).slice(2, 8)}`;
    const t0 = Date.now();
    let got: Message | undefined;
    if (!o.direct && await waitIdle(y, 120_000)) {
      log(`  asking ${handleOf(y)} to send ${token}`);
      await send(HUMAN, y, `MATRIX: wake-matrix test. Call the ${APP} \`send\` tool exactly once with to="${handleOf(x)}" and text="${token}". Do nothing else, and do not reply to this message.`);
      got = await waitFor(() => allMessages().find(m => m.body.includes(token) && m.from.harness === y.harness && m.from.id === y.id && m.receipt), o.agentTimeoutMs ?? 180_000);
      if (got) {
        const ok = got.receipt?.state === "woke";
        rows.push({ sender: handleOf(y), receiver: handleOf(x), mode: "agent-driven", result: ok ? "woke" : "failed", detail: got.receipt?.state ?? "?", seconds: Math.round((Date.parse(got.receipt!.at) - Date.parse(got.createdAt)) / 100) / 10 });
        log(`  ${ok ? "ok" : "FAILED"}: ${got.receipt?.state} ${got.receipt?.detail ?? ""}`);
        continue;
      }
      log(`  ${handleOf(y)} did not send within the timeout; falling back to a direct send`);
      await waitIdle(x, 120_000);
    }
    const m = await send(y, x, `${token} (direct, labelled as ${handleOf(y)})`);
    const ok = m.receipt?.state === "woke";
    rows.push({ sender: handleOf(y), receiver: handleOf(x), mode: "direct", result: ok ? "woke" : "failed", detail: m.receipt?.state ?? "?", seconds: Math.round((Date.parse(m.receipt!.at) - Date.parse(m.createdAt)) / 100) / 10 });
    log(`  ${ok ? "ok" : "FAILED"}: ${m.receipt?.state} ${m.receipt?.detail ?? ""}`);
    void t0;
  }
  const md = ["| Sender → idle receiver | Mode | Result | Wake confirmed after |", "|---|---|---|---|",
    ...rows.map(r => `| ${r.sender.split(":")[0]} → ${r.receiver.split(":")[0]} | ${r.mode} | ${r.result === "woke" ? "✅ woke" : `❌ ${r.detail}`} | ${r.seconds}s |`)].join("\n");
  return { ok: rows.every(r => r.result === "woke"), rows, markdown: md };
}
export { setAdapters };
