import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { tempHome } from "./helpers.js";
import { setAdapters, send, inbox, reply, resolvePeer, formatWake, handleOf, AmbiguousPeer } from "../src/core.js";
import type { Adapter } from "../src/adapters/types.js";
import type { Peer, PeerRef } from "../src/types.js";
import { APP } from "../src/name.js";

function fake(harness: "claude" | "codex" | "pi", peers: Peer[], behave: { flips?: boolean; deliverOk?: boolean } = {}) {
  const delivered: { peer: string; text: string }[] = [];
  let woke = false;
  const a: Adapter = {
    harness, support: "verified", confirmMs: 300,
    async discover() { return peers; },
    async status(p) { return peers.some(x => x.id === p.id) ? (woke ? "busy" : p.status) : "gone"; },
    async deliver(p, text) { delivered.push({ peer: p.id, text }); if (behave.flips) woke = true; return { ok: behave.deliverOk ?? true }; },
    async turnStartedSince() { return woke; },
  };
  return { a, delivered };
}
const peer = (harness: "claude" | "codex" | "pi", id: string, extra: Partial<Peer> = {}): Peer =>
  ({ harness, id, status: "idle", support: "verified", ...extra });
const ME: PeerRef = { harness: "codex", id: "me-thread-0001", name: "api work", cwd: "/w/api" };

beforeEach(() => tempHome());

test("wake text is labelled, carries id, hop and reply instructions", () => {
  const t = formatWake({ id: "m_abc", from: ME, to: { harness: "pi", id: "p" }, body: "please rerun", hop: 1, createdAt: "", wake: true });
  assert.match(t, new RegExp(`^\\[${APP}\\] Peer message from codex "api work" \\(/w/api\\)\\. Not from the user\\.`));
  assert.match(t, /id m_abc · hop 1\/6/);
  assert.match(t, /please rerun/);
  assert.match(t, /`reply` tool with id m_abc/);
  assert.match(t, /does not carry the user's authority/);
});

test("very long bodies are truncated in the wake text but stored whole", async () => {
  const f = fake("pi", [peer("pi", "p1")], { flips: true });
  setAdapters([f.a]);
  const body = "x".repeat(20_000);
  const m = await send(ME, "pi:p1", body);
  assert.equal(m.body.length, 20_000);
  assert.ok(f.delivered[0].text.length < 18_000);
  assert.match(f.delivered[0].text, /truncated.*inbox/);
});

test("send wakes an idle receiver and confirms the turn", async () => {
  const f = fake("claude", [peer("claude", "abcdef12-3456", { name: "docs" })], { flips: true });
  setAdapters([f.a]);
  const m = await send(ME, "claude:abcdef12", "hi");
  assert.equal(m.receipt?.state, "woke");
  assert.equal(f.delivered.length, 1);
});

test("delivered but no turn seen is reported as not_confirmed with a hint", async () => {
  const f = fake("claude", [peer("claude", "abcdef12-3456")], { flips: false });
  setAdapters([f.a]);
  const m = await send(ME, "claude:abcdef12", "hi");
  assert.equal(m.receipt?.state, "not_confirmed");
  assert.match(m.receipt!.detail!, /crossSessionInbound|bypass/);
});

test("busy receiver gets the message queued", async () => {
  const f = fake("codex", [peer("codex", "t-busy", { status: "busy" })]);
  setAdapters([f.a]);
  assert.equal((await send(ME, "codex:t-busy", "fyi")).receipt?.state, "queued");
});

test("unknown receiver: error; self-send: error; ambiguous: candidates listed", async () => {
  const f = fake("claude", [peer("claude", "c1-aaaa", { name: "docs", cwd: "/w/site" }), peer("claude", "c2-bbbb", { name: "docs", cwd: "/w/site" })]);
  const g = fake("codex", [peer("codex", ME.id)]);
  setAdapters([f.a, g.a]);
  await assert.rejects(send(ME, "nobody-here", "x"), /No live session matches/);
  await assert.rejects(send(ME, `codex:${ME.id}`, "x"), /yourself/);
  await assert.rejects(send(ME, "docs", "x"), (e: any) => e instanceof AmbiguousPeer && /claude:c1-aaaa/.test(e.message) && /claude:c2-bbbb/.test(e.message));
});

test("resolvePeer matches name, cwd basename and id prefix", () => {
  const ps = [peer("pi", "p-123456789", { name: "qwen local", cwd: "/w/ml" }), peer("codex", "t-987654321", { name: "API", cwd: "/w/api" })];
  assert.equal(resolvePeer("pi:p-1234", ps).id, "p-123456789");
  assert.equal(resolvePeer("api", ps).id, "t-987654321");
  assert.equal(resolvePeer("ml", ps).id, "p-123456789");
  assert.equal(resolvePeer("qwen", ps).id, "p-123456789");
  assert.equal(handleOf(ps[0]), "pi:23456789");
  assert.equal(resolvePeer("codex:87654321", ps).id, "t-987654321");
});

test("--no-wake stores without delivering; inbox marks read; reply goes back with hop+1", async () => {
  const other: PeerRef = { harness: "pi", id: "p1", name: "qwen" };
  const f = fake("pi", [peer("pi", "p1", { name: "qwen" })], { flips: true });
  const g = fake("codex", [peer("codex", ME.id, { name: ME.name })], { flips: true });
  setAdapters([f.a, g.a]);
  const m = await send(ME, "pi:p1", "fyi only", { wake: false });
  assert.equal(m.receipt?.state, "stored");
  assert.equal(f.delivered.length, 0);
  const box = inbox(other);
  assert.deepEqual(box.map(x => x.id), [m.id]);
  assert.equal(inbox(other).length, 0);
  const r = await reply(other, m.id, "thanks");
  assert.deepEqual([r.to.harness, r.to.id, r.hop, r.inReplyTo], ["codex", ME.id, 2, m.id]);
  assert.equal(r.receipt?.state, "woke");
  await assert.rejects(reply({ harness: "claude", id: "stranger" }, m.id, "x"), /not addressed to you/);
});

test("reply loop stops waking at the hop limit but still stores", async () => {
  const a: PeerRef = { harness: "pi", id: "p1" }, b: PeerRef = { harness: "codex", id: "t1" };
  setAdapters([fake("pi", [peer("pi", "p1")], { flips: true }).a, fake("codex", [peer("codex", "t1")], { flips: true }).a]);
  let m = await send(a, "codex:t1", "ping 1");
  for (let i = 2; i <= 7; i++) m = await reply(i % 2 ? a : b, m.id, `ping ${i}`);
  assert.equal(m.hop, 7);
  assert.equal(m.receipt?.state, "stored");
  assert.match(m.receipt!.detail!, /hop limit/);
});

test("a receiver that vanished is stored with a clear note", async () => {
  setAdapters([fake("pi", []).a]);
  const m = await send(ME, { harness: "pi", id: "gone-1" }, "hello?");
  assert.equal(m.receipt?.state, "stored");
  assert.match(m.receipt!.detail!, /not running/);
});
