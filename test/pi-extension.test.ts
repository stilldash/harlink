import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempHome } from "./helpers.js";
import { tmp } from "./fakes.js";
import { ENV_PREFIX } from "../src/name.js";
import ext from "../extension/pi.js";
import { pi as piAdapter } from "../src/adapters/pi.js";

test("pi extension: registers, wakes through its socket, tracks turns, cleans up", async () => {
  const home = tempHome();
  process.env[`${ENV_PREFIX}_SOCK_DIR`] = tmp("aw-sock-");
  const handlers: Record<string, Function> = {};
  const sent: any[] = [];
  const fakePi = {
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    sendMessage: (msg: any, opts: any) => sent.push({ msg, opts }),
    getSessionName: () => "local qwen",
  };
  ext(fakePi);
  // The extension is loaded under a placeholder app name in tests; point its state at the same temp home.
  process.env["__APP___HOME".toUpperCase()] = home;
  await handlers.session_start({}, { sessionManager: { getSessionId: () => "pi-sess-1", getCwd: () => "/w/ml" }, isIdle: () => true });
  await new Promise(r => setTimeout(r, 50));
  const regFile = join(home, "peers", "pi", "pi-sess-1.json");
  assert.ok(existsSync(regFile));
  const reg = JSON.parse(readFileSync(regFile, "utf8"));
  assert.deepEqual([reg.cwd, reg.name, reg.status], ["/w/ml", "local qwen", "idle"]);

  // Through the real adapter (its registry dir must match the extension's).
  const peer = { harness: "pi" as const, id: "pi-sess-1", status: "idle" as const, support: "verified" as const, address: reg.socket, pid: process.pid };
  assert.deepEqual(await piAdapter.deliver(peer, "hello pi"), { ok: true });
  assert.equal(sent[0].msg.content, "hello pi");
  assert.deepEqual(sent[0].opts, { triggerTurn: true, deliverAs: "steer" });

  const t0 = Date.now() - 1;
  await handlers.agent_start();
  assert.equal(await piAdapter.turnStartedSince(peer, t0), true);
  await handlers.agent_end();
  await handlers.session_shutdown();
  assert.equal(existsSync(regFile), false);
  assert.equal(existsSync(reg.socket), false);
});
