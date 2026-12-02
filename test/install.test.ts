import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tempHome } from "./helpers.js";
import { tmp } from "./fakes.js";
import { install, uninstall, stripBlock, codexBlock, stableNode } from "../src/install.js";
import { APP } from "../src/name.js";

function fakeHome() {
  const h = tmp("aw-home-");
  process.env.HOME = h; process.env.CLAUDE_BIN = "none"; tempHome();
  mkdirSync(join(h, ".codex")); mkdirSync(join(h, ".claude")); mkdirSync(join(h, ".pi", "agent"), { recursive: true });
  writeFileSync(join(h, ".claude.json"), JSON.stringify({ mcpServers: { other: { command: "x" } }, permissions: { allow: ["Bash(ls)"] } }));
  writeFileSync(join(h, ".codex", "config.toml"), 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n');
  return h;
}

test("install is idempotent and surgical; uninstall reverses it and keeps user edits", async () => {
  const realHome = process.env.HOME;
  const h = fakeHome();
  try {
    await install(); await install();
    const cj = JSON.parse(readFileSync(join(h, ".claude.json"), "utf8"));
    assert.deepEqual(Object.keys(cj.mcpServers), ["other", APP]);
    assert.deepEqual(cj.permissions, { allow: ["Bash(ls)"] });
    const toml = readFileSync(join(h, ".codex", "config.toml"), "utf8");
    assert.equal(toml.split(`# >>> ${APP} >>>`).length, 2);
    assert.match(toml, /default_tools_approval_mode = "approve"/);
    const ext = readFileSync(join(h, ".pi", "agent", "extensions", `${APP}.ts`), "utf8");
    assert.ok(ext.includes(`const NODE = ${JSON.stringify(stableNode())}`) && ext.includes(`const APP = "${APP}"`));
    // the user edits Codex config after install
    writeFileSync(join(h, ".codex", "config.toml"), toml + '\n[profiles.fast]\nmodel = "z"\n');
    await uninstall();
    const after = readFileSync(join(h, ".codex", "config.toml"), "utf8");
    assert.ok(!after.includes(APP));
    assert.match(after, /\[mcp_servers\.other\]/);
    assert.match(after, /\[profiles\.fast\]/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(h, ".claude.json"), "utf8")).mcpServers), ["other"]);
    assert.equal(existsSync(join(h, ".pi", "agent", "extensions", `${APP}.ts`)), false);
  } finally { process.env.HOME = realHome; }
});

test("stripBlock leaves text without a block unchanged", () => {
  const t = 'a = 1\n\n[x]\nb = 2\n';
  assert.equal(stripBlock(t), t);
  assert.equal(stripBlock(t + "\n" + codexBlock("/n", "/c") + "\n").trimEnd(), t.trimEnd());
});
