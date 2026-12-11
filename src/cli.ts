#!/usr/bin/env node
import { APP, VERSION } from "./name.js";
import { AmbiguousPeer, UnknownPeer, inbox, listPeers, reply, send } from "./core.js";
import { resolveSelf } from "./identity.js";
import { renderInbox, renderPeers, renderReceipt } from "./render.js";

const HELP = `${APP} ${VERSION}: message other AI coding sessions on this computer and wake idle ones.

Usage:
  ${APP} peers [--json]                 list live Claude Code, Codex, pi, T3 Code and Antigravity sessions
  ${APP} send <to> <text...> [--no-wake] send a message (to = handle, name or folder)
  ${APP} inbox [--all] [--json]         read messages sent to you
  ${APP} reply <id> <text...>           answer a message
  ${APP} whoami                         which session you are
  ${APP} install | uninstall            add/remove the MCP server and pi extension
  ${APP} doctor                         check harnesses and settings
  ${APP} matrix [--direct] [--peers a,b] run the wake matrix against live sessions
  ${APP} mcp                            run the MCP server on stdio

Options: --as harness:id   act as that session (tests and scripts)
`;

function parse(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      if (v !== undefined) flags[k] = v;
      else if (["as", "peers", "timeout"].includes(k)) flags[k] = argv[++i] ?? "";
      else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parse(rest);
  const json = !!flags.json;
  const out = (text: string, data?: unknown) => console.log(json && data !== undefined ? JSON.stringify(data, null, 2) : text);
  const self = () => resolveSelf({ as: typeof flags.as === "string" ? flags.as : undefined });
  switch (cmd) {
    case undefined: case "help": case "-h": case "--help": console.log(HELP); return 0;
    case "-v": case "--version": case "version": console.log(VERSION); return 0;
    case "mcp": { const { serveMcp } = await import("./mcp.js"); await serveMcp(); return 0; }
    case "peers": { const p = await listPeers(); out(renderPeers(p, await self()), p); return 0; }
    case "whoami": { const s = await self(); out(`${s.harness}:${s.id}${s.name ? ` "${s.name}"` : ""}`, s); return 0; }
    case "send": {
      if (pos.length < 2) throw new Error(`usage: ${APP} send <to> <text...>`);
      const m = await send(await self(), pos[0], pos.slice(1).join(" "), { wake: !flags["no-wake"] });
      out(renderReceipt(m), m); return m.receipt?.state === "failed" ? 1 : 0;
    }
    case "inbox": { const m = inbox(await self(), { all: !!flags.all }); out(renderInbox(m), m); return 0; }
    case "reply": {
      if (pos.length < 2) throw new Error(`usage: ${APP} reply <id> <text...>`);
      const m = await reply(await self(), pos[0], pos.slice(1).join(" "), { wake: !flags["no-wake"] });
      out(renderReceipt(m), m); return 0;
    }
    case "install": { const { install } = await import("./install.js"); console.log(await install({ dryRun: !!flags["dry-run"] })); return 0; }
    case "uninstall": { const { uninstall } = await import("./install.js"); console.log(await uninstall()); return 0; }
    case "doctor": { const { doctor } = await import("./install.js"); console.log(await doctor()); return 0; }
    case "matrix": {
      const { runMatrix } = await import("./matrix.js");
      const r = await runMatrix({ direct: !!flags.direct, peers: typeof flags.peers === "string" ? flags.peers.split(",") : undefined, log: s => console.error(s) });
      console.log(r.markdown); return r.ok ? 0 : 1;
    }
    default: console.error(`Unknown command "${cmd}".\n\n${HELP}`); return 2;
  }
}

main().then(code => { process.exitCode = code; }, e => {
  const msg = e instanceof AmbiguousPeer || e instanceof UnknownPeer ? e.message : e?.message ?? String(e);
  console.error(`${APP}: ${msg}`);
  process.exitCode = 1;
});
