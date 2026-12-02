import net from "node:net";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFrames, encodeFrame } from "../src/adapters/codex-ws.js";

export const tmp = (p = "aw-fake-") => mkdtempSync(join(tmpdir(), p));

/** A Unix socket that records lines and optionally answers each with `reply`. */
export function lineServer(path: string, reply?: (line: string) => string): Promise<{ lines: string[]; close: () => void }> {
  const lines: string[] = [];
  const srv = net.createServer(c => {
    let buf = "";
    c.on("data", d => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        lines.push(l);
        if (reply) c.write(reply(l) + "\n");
      }
    });
  });
  return new Promise(r => srv.listen(path, () => r({ lines, close: () => srv.close() })));
}

/** A fake Codex app-server daemon: WebSocket over a Unix socket answering a few JSON-RPC methods. */
export function fakeCodexDaemon(path: string, threads: any[]): Promise<{ close: () => void; calls: string[] }> {
  const calls: string[] = [];
  const srv = net.createServer(c => {
    let buf: Buffer = Buffer.alloc(0), up = false;
    c.on("data", d => {
      buf = Buffer.concat([buf, d as Buffer]);
      if (!up) {
        const i = buf.indexOf("\r\n\r\n"); if (i < 0) return;
        const key = /Sec-WebSocket-Key: (.+)\r\n/i.exec(buf.subarray(0, i).toString())![1];
        const acc = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        c.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
        buf = Buffer.from(buf.subarray(i + 4)); up = true;
      }
      const [frames, rest] = decodeFrames(buf); buf = rest;
      for (const f of frames) {
        const m = JSON.parse(f.data.toString());
        calls.push(m.method);
        if (m.id == null) continue;
        let result: any = {};
        if (m.method === "thread/loaded/list") result = { data: threads.map(t => t.id), nextCursor: null };
        if (m.method === "thread/read") result = { thread: threads.find(t => t.id === m.params.threadId) };
        c.write(encodeFrame(JSON.stringify({ id: m.id, result }), false));
      }
    });
  });
  return new Promise(r => srv.listen(path, () => r({ close: () => srv.close(), calls })));
}

/** A fake `codex` binary that records its argv to a file. */
export function fakeCodexBin(dir: string): { bin: string; log: string } {
  const log = join(dir, "argv.log"), bin = join(dir, "codex");
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${log}"\necho queued\n`);
  chmodSync(bin, 0o755);
  return { bin, log };
}

export function fakeClaudeSession(dir: string, s: { pid: number; sessionId: string; socket: string; status?: string; name?: string; cwd?: string }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${s.pid}.json`), JSON.stringify({
    pid: s.pid, sessionId: s.sessionId, cwd: s.cwd ?? "/work/app", name: s.name ?? "○ fix tests",
    status: s.status ?? "idle", messagingSocketPath: s.socket, kind: "interactive",
  }));
}
