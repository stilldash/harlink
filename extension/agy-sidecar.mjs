// Antigravity sidecar bridge installed by `harlink install`. Antigravity App runs this
// process with its local API address, CSRF token and `agentapi` CLI on PATH, and the
// bridge exposes a private Unix socket so harlink can list and wake conversations across
// projects and harnesses without opening any TCP port.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RAW_APP = "__APP__";
const APP = RAW_APP === "__" + "APP__" ? "harlink" : RAW_APP;
const ENV_PREFIX = APP.toUpperCase().replace(/[^A-Z0-9]/g, "_");

const homeDir = () => process.env.HOME || homedir();
const stateDir = () =>
  process.env[`${ENV_PREFIX}_HOME`] || join(process.env.XDG_STATE_HOME || join(homeDir(), ".local", "state"), APP);
const sockDir = () => process.env[`${ENV_PREFIX}_SOCK_DIR`] || `/tmp/${APP}-${userInfo().uid}`;

function writeJsonAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function projectCwd(projectId, home = homeDir()) {
  if (!projectId || projectId === "outside-of-project") return undefined;
  try {
    const raw = readFileSync(join(home, ".gemini", "config", "projects", `${projectId}.json`), "utf8");
    const res = JSON.parse(raw)?.projectResources?.resources?.[0];
    const uri = res?.folderUri ?? res?.gitFolder?.folderUri;
    if (typeof uri === "string" && uri.startsWith("file://")) return fileURLToPath(uri);
  } catch { /* project config is best-effort */ }
  return undefined;
}

function findAgentApi(home = homeDir()) {
  const override = process.env[`${ENV_PREFIX}_AGY_AGENTAPI_BIN`];
  if (override) return override;
  const bundled = join(home, ".gemini", "antigravity", "bin", "agentapi");
  return existsSync(bundled) ? bundled : "agentapi";
}

function execAgentApi(bin, args, timeout = 30_000) {
  return new Promise(resolve => {
    execFile(bin, args, { timeout }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, out: String(stdout).trim() });
      const msg = String(stderr || stdout || err.message || "agentapi failed").trim();
      resolve({ ok: false, error: msg.slice(0, 300) });
    });
  });
}

async function rpc(lsAddress, csrfToken, method, body) {
  const res = await fetch(`http://${lsAddress}/product.v1.ConversationService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": csrfToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`ConversationService/${method} HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return await res.json();
}

export async function startBridge(opts = {}) {
  const lsAddress = opts.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? "";
  const csrfToken = opts.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? "";
  if (!lsAddress || !csrfToken) {
    throw new Error("ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN must be set");
  }
  const home = opts.home ?? homeDir();
  const sDir = opts.sockDir ?? sockDir();
  const regDir = opts.regDir ?? join(stateDir(), "peers", "agy");
  const socket = join(sDir, "agy-bridge.sock");
  const regFile = join(regDir, "bridge.json");
  const agentApiBin = opts.agentApiBin ?? findAgentApi(home);
  const sendFlags = opts.sendFlags ?? ["--as-user"];

  mkdirSync(sDir, { recursive: true, mode: 0o700 });
  mkdirSync(regDir, { recursive: true, mode: 0o700 });
  rmSync(socket, { force: true });

  const saveReg = () => {
    writeJsonAtomic(regFile, {
      pid: process.pid,
      socket,
      lsAddress,
      startedAt: new Date().toISOString(),
    });
  };

  async function handle(req) {
    switch (req?.op) {
      case "ping":
        return { ok: true, pid: process.pid };
      case "list": {
        const conversations = [];
        let pageToken = "";
        for (let page = 0; page < 5; page++) {
          const body = { pageSize: 100, includeArchived: false, ...(pageToken ? { pageToken } : {}) };
          const data = await rpc(lsAddress, csrfToken, "ListConversations", body);
          for (const c of data?.conversations ?? []) {
            if (c?.metadata?.parentConversationId) continue;
            const cwd = projectCwd(c?.metadata?.projectId, home);
            conversations.push(cwd ? { ...c, cwd } : c);
          }
          pageToken = data?.nextPageToken || "";
          if (!pageToken) break;
        }
        return { ok: true, conversations };
      }
      case "get": {
        if (typeof req.id !== "string" || !req.id) return { ok: false, error: "missing id" };
        const conversation = await rpc(lsAddress, csrfToken, "GetConversation", { conversationId: req.id });
        return { ok: true, conversation };
      }
      case "send": {
        if (typeof req.id !== "string" || !req.id) return { ok: false, error: "missing id" };
        if (typeof req.text !== "string" || !req.text) return { ok: false, error: "missing text" };
        const flags = req.asUser === false ? [] : req.asUser ? ["--as-user"] : sendFlags;
        return await execAgentApi(agentApiBin, ["send-message", ...flags, "--", req.id, req.text]);
      }
      default:
        return { ok: false, error: `unknown op: ${String(req?.op ?? "")}` };
    }
  }

  let closed = false;
  const server = createServer(conn => {
    let buf = "";
    conn.on("error", () => {});
    conn.on("data", chunk => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        Promise.resolve().then(async () => {
          let req;
          try { req = JSON.parse(line); } catch { return { ok: false, error: "invalid json" }; }
          try { return await handle(req); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
        }).then(res => {
          if (!conn.destroyed) conn.write(JSON.stringify(res) + "\n");
        });
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.removeListener("error", reject);
      try { chmodSync(socket, 0o600); } catch {}
      saveReg();
      resolve();
    });
  });

  const close = () => {
    if (closed) return;
    closed = true;
    try { server.close(); } catch {}
    rmSync(socket, { force: true });
    rmSync(regFile, { force: true });
  };

  return { socket, regFile, close };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  const bridge = await startBridge();
  const shutdown = () => {
    bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.once("exit", () => bridge.close());
}
