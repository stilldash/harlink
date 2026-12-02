import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { tempHome } from "./helpers.js";
import { serveMcp } from "../src/mcp.js";
import { setAdapters } from "../src/core.js";
import { APP } from "../src/name.js";

function client() {
  const input = new PassThrough(), output = new PassThrough();
  serveMcp(input, output);
  let buf = ""; const waiters = new Map<number, (v: any) => void>();
  output.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
  let id = 0;
  return (method: string, params: any = {}) => new Promise<any>(r => { const n = ++id; waiters.set(n, r); input.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
}

test("MCP: initialize, five tools, whoami from Codex metadata", async () => {
  tempHome(); setAdapters([]);
  const rpc = client();
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "t", version: "0" } });
  assert.equal(init.result.serverInfo.name, APP);
  assert.match(init.result.instructions, /not from the user/);
  const tools = await rpc("tools/list");
  assert.deepEqual(tools.result.tools.map((t: any) => t.name), ["peers", "send", "inbox", "reply", "whoami"]);
  const who = await rpc("tools/call", { name: "whoami", arguments: {}, _meta: { threadId: "t-42" } });
  assert.equal(who.result.content[0].text, "codex:t-42");
  const bad = await rpc("tools/call", { name: "send", arguments: { to: "nobody", text: "x" }, _meta: { threadId: "t-42" } });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /No live session/);
});
