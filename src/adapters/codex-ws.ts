import net from "node:net";
import { randomBytes } from "node:crypto";
import { APP, VERSION } from "../name.js";

/**
 * Minimal JSON-RPC client for the Codex app-server daemon. The daemon's control
 * socket speaks WebSocket over a Unix socket; we only need text frames.
 */
export function encodeFrame(payload: string, mask = true): Buffer {
  const p = Buffer.from(payload);
  const len = p.length;
  const head: number[] = [0x81];
  const m = mask ? 0x80 : 0;
  let ext: Buffer;
  if (len < 126) { head.push(m | len); ext = Buffer.alloc(0); }
  else if (len < 65536) { head.push(m | 126); ext = Buffer.alloc(2); ext.writeUInt16BE(len); }
  else { head.push(m | 127); ext = Buffer.alloc(8); ext.writeBigUInt64BE(BigInt(len)); }
  if (!mask) return Buffer.concat([Buffer.from(head), ext, p]);
  const key = randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = p[i] ^ key[i % 4];
  return Buffer.concat([Buffer.from(head), ext, key, body]);
}

/** Pull complete frames off a buffer. Returns [messages, rest]. Handles masked and unmasked. */
export function decodeFrames(buf: Buffer): [{ op: number; data: Buffer }[], Buffer] {
  const out: { op: number; data: Buffer }[] = [];
  while (buf.length >= 2) {
    const op = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    const keyLen = masked ? 4 : 0;
    if (buf.length < off + keyLen + len) break;
    let data = buf.subarray(off + keyLen, off + keyLen + len);
    if (masked) { const k = buf.subarray(off, off + 4); data = Buffer.from(data.map((b, i) => b ^ k[i % 4])); }
    out.push({ op, data: Buffer.from(data) });
    buf = buf.subarray(off + keyLen + len);
  }
  return [out, buf];
}

export interface RpcCall { method: string; params?: unknown }

/** Open a session, run `initialize`, then the calls in order (each may depend on earlier results). */
export function codexSession<T>(socketPath: string, body: (rpc: (c: RpcCall) => Promise<any>) => Promise<T>, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const s = net.connect(socketPath);
    let buf: Buffer = Buffer.alloc(0), upgraded = false, nextId = 1, settled = false;
    const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
    const end = (err?: Error, v?: T) => { if (settled) return; settled = true; clearTimeout(timer); s.destroy(); err ? reject(err) : resolve(v as T); };
    const timer = setTimeout(() => end(new Error("codex app-server did not answer in time")), timeoutMs);
    const rpc = (c: RpcCall) => new Promise<any>((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      s.write(encodeFrame(JSON.stringify({ jsonrpc: "2.0", id, method: c.method, params: c.params ?? {} })));
    });
    s.on("error", e => end(e));
    s.on("close", () => end(new Error("codex app-server closed the connection")));
    s.on("connect", () => {
      const key = randomBytes(16).toString("base64");
      s.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    s.on("data", d => {
      buf = Buffer.concat([buf, d as Buffer]);
      if (!upgraded) {
        const i = buf.indexOf("\r\n\r\n");
        if (i < 0) return;
        const status = buf.subarray(0, i).toString().split("\r\n")[0];
        if (!/ 101 /.test(status)) return end(new Error(`codex app-server refused upgrade: ${status}`));
        upgraded = true;
        buf = Buffer.from(buf.subarray(i + 4));
        rpc({ method: "initialize", params: { clientInfo: { name: APP, version: VERSION }, capabilities: { experimentalApi: true } } })
          .then(() => { s.write(encodeFrame(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }))); return body(rpc); })
          .then(v => end(undefined, v), e => end(e));
      }
      const [frames, rest] = decodeFrames(buf);
      buf = rest;
      for (const f of frames) {
        if (f.op === 8) return end(new Error("codex app-server closed the socket"));
        if (f.op !== 1) continue;
        let m: any;
        try { m = JSON.parse(f.data.toString()); } catch { continue; }
        if (m.id != null && pending.has(m.id)) {
          const p = pending.get(m.id)!; pending.delete(m.id);
          m.error ? p.rej(new Error(m.error.message ?? "rpc error")) : p.res(m.result);
        }
      }
    });
  });
}
