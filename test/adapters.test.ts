import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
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
  process.env.CODEX_ROLLOUTS_FOR_TEST = "";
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
  process.env.CODEX_ROLLOUTS_FOR_TEST = "";
  process.env.CODEX_CONTROL_SOCKET = "/nonexistent/ctl.sock";
  assert.deepEqual(await codex.discover(), []);
});

test("codex: finds standalone (--no-daemon) sessions through their open rollout file", async () => {
  const realHome = process.env.HOME; process.env.HOME = tempHome();
  process.env.CODEX_CONTROL_SOCKET = "/nonexistent/ctl.sock";
  const id = "01a23895-49ca-79b2-9834-0b15ed6fcd2a";
  const dir = join(process.env.HOME!, ".codex", "sessions", "2026", "12", "02"); mkdirSync(dir, { recursive: true });
  const path = join(dir, `rollout-2026-12-02T22-07-17-${id}.jsonl`);
  const ev = (ts: string, type: string) => JSON.stringify({ timestamp: ts, type: "event_msg", payload: { type } });
  writeFileSync(path, [JSON.stringify({ timestamp: "2026-12-02T21:07:17Z", type: "session_meta", payload: { id, cwd: "/w/orca" } }),
    ev("2026-12-02T21:07:18Z", "task_started"), ev("2026-12-02T21:07:22Z", "task_complete")].join("\n") + "\n");
  writeFileSync(join(process.env.HOME!, ".codex", "session_index.jsonl"), JSON.stringify({ id, thread_name: "Say ready", updated_at: "x" }) + "\n");
  process.env.CODEX_ROLLOUTS_FOR_TEST = `${process.pid}=${path}`;
  const peers = await codex.discover();
  assert.deepEqual(peers.map(p => [p.id, p.name, p.cwd, p.status]), [[id, "Say ready", "/w/orca", "idle"]]);
  const since = Date.now();
  assert.equal(await codex.turnStartedSince(peers[0], since), false);
  writeFileSync(path, ev(new Date(since + 10).toISOString(), "task_started") + "\n", { flag: "a" });
  assert.equal(await codex.status(peers[0]), "busy");
  assert.equal(await codex.turnStartedSince(peers[0], since), true);
  assert.equal(await codex.status({ ...peers[0], pid: 999999 }), "gone");
  process.env.CODEX_ROLLOUTS_FOR_TEST = ""; process.env.HOME = realHome;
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

test("t3: lists recent threads, sends with the CLI, confirms the run it started", async () => {
  const d = tmp(); process.env.T3CODE_HOME = d;
  mkdirSync(join(d, "userdata"), { recursive: true });
  writeFileSync(join(d, "userdata", "statev2.sqlite"), "");
  writeFileSync(join(d, "userdata", "server-runtime.json"), JSON.stringify({ pid: process.pid }));
  const sq = join(d, "sqlite3");
  writeFileSync(sq, `#!/bin/sh\necho '[{"id":"mcp:aaaa-1111","title":"api work","provider":"codex","cwd":"/w/api"}]'\n`); chmodSync(sq, 0o755);
  process.env.T3_SQLITE_BIN = sq;
  const state = join(d, "state"); writeFileSync(state, "completed");
  const log = join(d, "argv.log"), bin = join(d, "t3");
  writeFileSync(bin, `#!/bin/sh
if [ "$2" = "send" ]; then for a in "$@"; do printf '%s\\n' "$a"; done > "${log}"; echo starting > "${state}"; echo '{"runId":"run-2","status":"starting"}'; exit 0; fi
s=$(cat "${state}"); r=run-1; [ "$s" = starting ] && r=run-2
echo "{\\"thread\\":{\\"status\\":\\"$s\\",\\"latestRunId\\":\\"$r\\",\\"updatedAt\\":\\"2026-01-01T00:00:00Z\\"}}"
`); chmodSync(bin, 0o755);
  process.env.T3_BIN = bin;
  const { t3 } = await import("../src/adapters/t3.js");
  const peers = await t3.discover();
  assert.deepEqual(peers.map(p => [p.id, p.name, p.cwd, p.status]), [["mcp:aaaa-1111", "api work (codex)", "/w/api", "idle"]]);
  const since = Date.now();
  assert.equal(await t3.turnStartedSince(peers[0], since), false);
  assert.equal((await t3.deliver(peers[0], "hi")).ok, true);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["thread", "send", "mcp:aaaa-1111", "hi", "--json"]);
  assert.equal(await t3.turnStartedSince(peers[0], since), true);
  assert.equal(await t3.status(peers[0]), "busy");
  writeFileSync(join(d, "userdata", "server-runtime.json"), JSON.stringify({ pid: 999999 }));
  assert.deepEqual(await t3.discover(), []);
  delete process.env.T3CODE_HOME; delete process.env.T3_BIN; delete process.env.T3_SQLITE_BIN;
});
