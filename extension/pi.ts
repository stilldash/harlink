// pi extension installed by the messenger's `install` command. It makes this pi session
// reachable by other agent sessions: it listens on a private Unix socket, turns each
// incoming peer message into a turn (or steers the running one), publishes the session in
// a small registry file, and registers the MCP server so the model can send and reply.
import { createServer, type Server } from "node:net";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

// Filled in by `install`. The fallbacks keep the file loadable in tests.
const APP = "__APP__";
const NODE = "__NODE__";
const CLI = "__CLI__";

const envPrefix = APP.toUpperCase().replace(/[^A-Z0-9]/g, "_");
const stateDir = () =>
  process.env[`${envPrefix}_HOME`] || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), APP);
// Unix socket paths are limited to ~104 bytes on macOS, so sockets live in a short /tmp dir.
const sockDir = () => process.env[`${envPrefix}_SOCK_DIR`] || `/tmp/${APP}-${userInfo().uid}`;

export default function (pi: any) {
  let server: Server | undefined;
  let ctxRef: any;
  let reg: { id: string; pid: number; cwd?: string; name?: string; socket: string; status: string; lastTurnAt?: number } | undefined;

  const regPath = () => join(stateDir(), "peers", "pi", `${reg!.id}.json`);
  const save = () => {
    if (!reg) return;
    try {
      mkdirSync(join(stateDir(), "peers", "pi"), { recursive: true, mode: 0o700 });
      const tmp = `${regPath()}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(reg), { mode: 0o600 });
      renameSync(tmp, regPath());
    } catch { /* registry is best effort; never break the session */ }
  };
  const stop = () => {
    try { server?.close(); } catch {}
    if (reg) { rmSync(reg.socket, { force: true }); rmSync(regPath(), { force: true }); }
    server = undefined; reg = undefined;
  };

  pi.on("session_start", async (_e: any, ctx: any) => {
    stop();
    ctxRef = ctx;
    const sm = ctx?.sessionManager;
    const id: string | undefined = sm?.getSessionId?.();
    if (!id) return;
    mkdirSync(sockDir(), { recursive: true, mode: 0o700 });
    const socket = join(sockDir(), `${id}.sock`);
    rmSync(socket, { force: true });
    reg = { id, pid: process.pid, cwd: sm?.getCwd?.() ?? ctx?.cwd ?? process.cwd(), name: pi.getSessionName?.(), socket, status: "idle" };
    process.env[`${envPrefix}_SELF`] = `pi:${id}`;

    server = createServer(conn => {
      let buf = "";
      conn.on("error", () => {});
      conn.on("data", d => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          try {
            const { text } = JSON.parse(line);
            if (typeof text !== "string" || !text) throw new Error("no text");
            const idle = ctxRef?.isIdle ? !!ctxRef.isIdle() : reg?.status !== "busy";
            pi.sendMessage({ customType: APP, content: text, display: true }, { triggerTurn: true, deliverAs: "steer" });
            conn.write(JSON.stringify({ ok: true, idle }) + "\n");
          } catch (err: any) {
            conn.write(JSON.stringify({ ok: false, error: String(err?.message ?? err) }) + "\n");
          }
        }
      });
    });
    server.on("error", () => {});
    server.listen(socket, () => save());

    if (NODE !== "__NODE__" && pi.registerMcpServer) {
      try {
        pi.registerMcpServer(APP, {
          command: NODE, args: [CLI, "mcp"], env: { [`${envPrefix}_SELF`]: `pi:${id}` },
          // Five small tools the model should see without searching.
          exposure: "direct",
          description: "Message other AI coding sessions on this computer (Claude Code, Codex, pi) and wake idle ones.",
        });
      } catch { /* an mcp.json entry of the same name wins; that's fine */ }
    }
  });

  pi.on("agent_start", async () => { if (reg) { reg.status = "busy"; reg.lastTurnAt = Date.now(); save(); } });
  pi.on("agent_end", async () => {
    if (reg) { reg.status = "idle"; const n = pi.getSessionName?.(); if (n) reg.name = n; save(); }
  });
  pi.on("session_shutdown", async () => stop());
  process.once("exit", () => stop());
}
