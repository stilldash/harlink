import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempHome } from "./helpers.js";
import { tmp, lineServer, fakeCodexDaemon, fakeCodexBin, fakeClaudeSession } from "./fakes.js";
import { claude } from "../src/adapters/claude.js";
import { codex } from "../src/adapters/codex.js";
import { pi, piRegistryDir } from "../src/adapters/pi.js";

test("claude: discovers only live sessions and writes the native line", async () => {
  const d = tmp(); process.env.CLAUDE_SESSIONS_DIR = join(d, "sessions");
  const sock = join(d, "c.sock");
  const srv = await lineServer(sock);
  fakeClaudeSession(process.env.CLAUDE_SESSIONS_DIR, { pid: process.pid, sessionId: "aaaa1111-x", socket: sock });
  fakeClaudeSession(process.env.CLAUDE_SESSIONS_DIR, { pid: 999999, sessionId: "dead", socket: sock });
  const peers = await claude.discover();
  assert.equal(peers.length, 1);
  assert.deepEqual([peers[0].id, peers[0].name, peers[0].status, peers[0].cwd], ["aaaa1111-x", "fix tests", "idle", "/work/app"]);
  assert.equal((await claude.deliver(peers[0], "hello")).ok, true);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(JSON.parse(srv.lines[0]), { type: "user", message: { role: "user", content: "hello" } });
  assert.equal(await claude.status(peers[0]), "idle");
  srv.close();
});

test("claude: delivery to a missing socket fails cleanly", async () => {
  const r = await claude.deliver({ harness: "claude", id: "x", status: "idle", support: "verified", address: "/nonexistent/x.sock" }, "hi");
  assert.equal(r.ok, false);
  assert.match(r.detail!, /socket write failed/);
});

test("codex: discovers interactive threads over the daemon socket and queues via the CLI", async () => {
  const d = tmp(); process.env.CODEX_CONTROL_SOCKET = join(d, "ctl.sock");
  const daemon = await fakeCodexDaemon(process.env.CODEX_CONTROL_SOCKET, [
    { id: "t-1", name: "Fix flaky tests", cwd: "/w/api", status: { type: "idle" }, ephemeral: false, parentThreadId: null, canAcceptDirectInput: true },
    { id: "t-sub", name: "sub", cwd: "/w/api", status: { type: "idle" }, ephemeral: false, parentThreadId: "t-1" },
    { id: "t-exec", cwd: "/w", status: { type: "active", activeFlags: [] }, ephemeral: true },
  ]);
  const peers = await codex.discover();
  assert.deepEqual(peers.map(p => [p.id, p.name, p.cwd, p.status]), [["t-1", "Fix flaky tests", "/w/api", "idle"]]);
  assert.equal(await codex.status(peers[0]), "idle");
  const { bin, log } = fakeCodexBin(d); process.env.CODEX_BIN = bin;
  assert.equal((await codex.deliver(peers[0], "hi there")).ok, true);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["queue", "--thread", "t-1", "--message", "hi there"]);
  daemon.close();
});

test("codex: no daemon socket means no peers, not an error", async () => {
  process.env.CODEX_CONTROL_SOCKET = "/nonexistent/ctl.sock";
  assert.deepEqual(await codex.discover(), []);
});

test("pi: reads the extension registry, drops dead entries, delivers over its socket", async () => {
  tempHome();
  const d = tmp(); const sock = join(d, "pi.sock");
  const srv = await lineServer(sock, () => JSON.stringify({ ok: true, idle: true }));
  mkdirSync(piRegistryDir(), { recursive: true });
  writeFileSync(join(piRegistryDir(), "p1.json"), JSON.stringify({ id: "p1", pid: process.pid, cwd: "/w", name: "qwen", socket: sock, status: "idle" }));
  writeFileSync(join(piRegistryDir(), "p2.json"), JSON.stringify({ id: "p2", pid: 999999, socket: sock }));
  const peers = await pi.discover();
  assert.deepEqual(peers.map(p => p.id), ["p1"]);
  assert.equal((await pi.deliver(peers[0], "wake up")).ok, true);
  assert.deepEqual(JSON.parse(srv.lines[0]), { text: "wake up" });
  assert.equal(await pi.status({ ...peers[0], id: "p2" }), "gone");
  srv.close();
});
