import net from "node:net";

export function pidAlive(pid: number | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

/** Connect to a Unix socket, write one line, optionally read one line back. */
export function socketLine(path: string, line: string, opts: { expectReply?: boolean; timeoutMs?: number } = {}): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const s = net.connect(path);
    let buf = "";
    let done = false;
    const finish = (err?: Error, v?: string) => { if (done) return; done = true; clearTimeout(timer); s.destroy(); err ? reject(err) : resolve(v); };
    const timer = setTimeout(() => finish(new Error(`timed out talking to ${path}`)), opts.timeoutMs ?? 5000);
    s.on("error", e => finish(e));
    s.on("connect", () => {
      s.write(line.endsWith("\n") ? line : line + "\n", () => { if (!opts.expectReply) s.end(); });
    });
    s.on("data", d => {
      buf += d.toString();
      const i = buf.indexOf("\n");
      if (opts.expectReply && i >= 0) finish(undefined, buf.slice(0, i));
    });
    s.on("close", () => finish(undefined, opts.expectReply ? (buf || undefined) : undefined));
  });
}
