import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmp, fakeClaudeSession } from "./fakes.js";
import { resolveSelf, parseHandle, harnessOf } from "../src/identity.js";
import { ENV_PREFIX } from "../src/name.js";

const SELF = `${ENV_PREFIX}_SELF`;
const shell = { pid: 10, command: "/bin/zsh -l" };

test("parseHandle", () => {
  assert.deepEqual(parseHandle("codex:abc"), { harness: "codex", id: "abc" });
  assert.equal(parseHandle("nope"), null);
  assert.equal(parseHandle("weird:abc"), null);
});

test("harnessOf recognises the three binaries", () => {
  assert.equal(harnessOf("/Users/x/Library/Application Support/Claude/claude-code/2.1.330/abc/claude.app/Contents/MacOS/claude"), "claude");
  assert.equal(harnessOf("claude --resume"), "claude");
  assert.equal(harnessOf("codex -a never say hi"), "codex");
  assert.equal(harnessOf("/opt/homebrew/Caskroom/codex/0.163.0/bin/codex"), "codex");
  assert.equal(harnessOf("node /opt/homebrew/bin/pi"), "pi");
  assert.equal(harnessOf("pi --model qwen"), "pi");
  assert.equal(harnessOf("/bin/zsh -l"), undefined);
  assert.equal(harnessOf("node /x/harlink/dist/src/cli.js mcp"), undefined);
});

test("codex MCP metadata wins", async () => {
  const r = await resolveSelf({ meta: { threadId: "t-9" }, env: {}, ancestors: () => [] });
  assert.deepEqual(r, { harness: "codex", id: "t-9" });
});

test("explicit --as wins over everything", async () => {
  const r = await resolveSelf({ as: "pi:zz", meta: { threadId: "t-9" }, env: {}, ancestors: () => [] });
  assert.deepEqual(r, { harness: "pi", id: "zz" });
});

test("nearest claude ancestor maps through its sessions file", async () => {
  const d = tmp(); process.env.CLAUDE_SESSIONS_DIR = join(d, "s");
  fakeClaudeSession(process.env.CLAUDE_SESSIONS_DIR, { pid: 4242, sessionId: "cl-1", socket: "/x", name: "○ docs", cwd: "/w/docs" });
  const r = await resolveSelf({ env: {}, ancestors: () => [shell, { pid: 4242, command: "/a/claude.app/Contents/MacOS/claude" }] });
  assert.deepEqual(r, { harness: "claude", id: "cl-1", name: "docs", cwd: "/w/docs" });
});

test("codex nested under claude: nearest ancestor decides, leaked claude env ignored", async () => {
  const r = await resolveSelf({
    env: { CODEX_THREAD_ID: "t-1", CLAUDE_CODE_SESSION_ID: "leaked" },
    ancestors: () => [shell, { pid: 20, command: "codex exec hi" }, { pid: 30, command: "/a/claude.app/Contents/MacOS/claude" }],
  });
  assert.deepEqual(r, { harness: "codex", id: "t-1" });
});

test("pi ancestor uses the env its extension sets", async () => {
  const r = await resolveSelf({ env: { [SELF]: "pi:p-1" }, ancestors: () => [shell, { pid: 40, command: "node /opt/homebrew/bin/pi" }] });
  assert.deepEqual(r, { harness: "pi", id: "p-1" });
});

test("no harness anywhere is a human", async () => {
  const r = await resolveSelf({ env: {}, ancestors: () => [shell] });
  assert.equal(r.harness, "human");
});

test("a provider started by T3 Code is the T3 thread; leaked T3 env elsewhere is not", async () => {
  const t3app = { pid: 50, command: "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --require x" };
  const env = { T3CODE_THREAD_ID: "mcp:abc" } as NodeJS.ProcessEnv;
  assert.deepEqual(await resolveSelf({ env, ancestors: () => [{ pid: 40, command: "/Users/x/.local/bin/claude --output-format stream-json" }, t3app] }), { harness: "t3", id: "mcp:abc" });
  const r = await resolveSelf({ env, ancestors: () => [{ pid: 41, command: "codex -a never" }, { pid: 42, command: "-zsh" }, t3app] });
  assert.equal(r.harness, "codex");
});

test("handles accept harness names with digits", () => {
  assert.deepEqual(parseHandle("t3:mcp:abc"), { harness: "t3", id: "mcp:abc" });
});

test("a pi session that T3 Code runs is its T3 thread", async () => {
  const t3app = { pid: 50, command: "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --require x" };
  const env = { [`${ENV_PREFIX}_SELF`]: "pi:01a2388a-57ed" } as NodeJS.ProcessEnv;
  const r = await resolveSelf({ env, ancestors: () => [{ pid: 40, command: "pi" }, t3app], t3Lookup: id => id === "01a2388a-57ed" ? "mcp:c346" : undefined });
  assert.deepEqual(r, { harness: "t3", id: "mcp:c346" });
});
