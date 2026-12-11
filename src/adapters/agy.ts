import { execFile } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV_PREFIX } from "../name.js";
import { home, sub } from "../paths.js";
import { readJson } from "../store.js";
import type { Peer, PeerStatus } from "../types.js";
import type { Adapter } from "./types.js";
import { pidAlive, socketLine } from "./util.js";

/** Sidecar bridge registry written by the Antigravity harlink sidecar. */
export const agyBridgeRegistryPath = () => join(sub("peers", "agy"), "bridge.json");

export interface AgyBridgeRegistry {
  pid: number;
  socket: string;
  lsAddress?: string;
  startedAt?: string;
}

function readBridgeSocket(): string | undefined {
  const override = process.env[`${ENV_PREFIX}_AGY_BRIDGE_SOCKET`];
  if (override) return override;
  const regPath = agyBridgeRegistryPath();
  const r = readJson<AgyBridgeRegistry>(regPath);
  if (!r) return undefined;
  if (!pidAlive(r.pid) || !existsSync(r.socket)) {
    try { unlinkSync(regPath); } catch {}
    return undefined;
  }
  return r.socket;
}

function directEnv(): { lsAddress: string; csrfToken: string } | undefined {
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
  return lsAddress && csrfToken ? { lsAddress, csrfToken } : undefined;
}

function projectCwd(projectId?: string): string | undefined {
  if (!projectId || projectId === "outside-of-project") return undefined;
  try {
    const raw = readFileSync(join(home(), ".gemini", "config", "projects", `${projectId}.json`), "utf8");
    const res = JSON.parse(raw)?.projectResources?.resources?.[0];
    const uri = res?.folderUri ?? res?.gitFolder?.folderUri;
    if (typeof uri === "string" && uri.startsWith("file://")) return fileURLToPath(uri);
  } catch {}
  return undefined;
}

async function rpcDirect(env: { lsAddress: string; csrfToken: string }, method: string, body: unknown): Promise<any> {
  const res = await fetch(`http://${env.lsAddress}/product.v1.ConversationService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": env.csrfToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`ConversationService/${method} HTTP ${res.status}`);
  return await res.json();
}

async function bridgeCall(req: Record<string, unknown>, timeoutMs = 5000): Promise<any | undefined> {
  const sock = readBridgeSocket();
  if (!sock) return undefined;
  const raw = await socketLine(sock, JSON.stringify(req), { expectReply: true, timeoutMs });
  return raw ? JSON.parse(raw) : undefined;
}

async function listConversations(): Promise<any[]> {
  try {
    const res = await bridgeCall({ op: "list" });
    if (res?.ok && Array.isArray(res.conversations)) return res.conversations;
    if (res) return [];
  } catch {
    return [];
  }
  const env = directEnv();
  if (!env) return [];
  const out: any[] = [];
  let pageToken = "";
  for (let page = 0; page < 5; page++) {
    const data = await rpcDirect(env, "ListConversations", {
      pageSize: 100,
      includeArchived: false,
      ...(pageToken ? { pageToken } : {}),
    });
    for (const c of data?.conversations ?? []) {
      if (c?.metadata?.parentConversationId) continue;
      out.push(c);
    }
    pageToken = data?.nextPageToken || "";
    if (!pageToken) break;
  }
  return out;
}

async function getConversation(id: string): Promise<any | undefined> {
  try {
    const res = await bridgeCall({ op: "get", id });
    if (res !== undefined) return res.ok ? res.conversation : undefined;
  } catch {
    return undefined;
  }
  const env = directEnv();
  if (!env) return undefined;
  try { return await rpcDirect(env, "GetConversation", { conversationId: id }); } catch { return undefined; }
}

function findAgentApi(): string {
  const override = process.env[`${ENV_PREFIX}_AGY_AGENTAPI_BIN`];
  if (override) return override;
  const bundled = join(home(), ".gemini", "antigravity", "bin", "agentapi");
  return existsSync(bundled) ? bundled : "agentapi";
}

function deliverDirect(id: string, text: string): Promise<{ ok: boolean; detail?: string }> {
  return new Promise(resolve => {
    execFile(findAgentApi(), ["send-message", "--as-user", "--", id, text], { timeout: 30_000 }, (err, out, stderr) => {
      if (!err) return resolve({ ok: true });
      resolve({ ok: false, detail: `agentapi send-message failed: ${String(stderr || out || err.message).trim().slice(0, 300)}` });
    });
  });
}

const mapStatus = (s?: string): PeerStatus =>
  s === "RUN_STATE_RUNNING" || s === "RUN_STATE_CANCELLING"
    ? "busy"
    : s === "RUN_STATE_IDLE"
      ? "idle"
      : "unknown";

function toPeer(c: any): Peer {
  const name = String(c?.annotations?.title || c?.state?.summary || "").trim() || undefined;
  return {
    harness: "agy",
    id: String(c.id),
    name,
    cwd: c.cwd || projectCwd(c?.metadata?.projectId),
    status: mapStatus(c?.state?.runState),
    address: String(c.id),
    support: "verified",
  };
}

/** `updateTime` observed before our last send to each conversation, to avoid stale turn confirmations. */
const sentBefore = new Map<string, number>();

export const agy: Adapter = {
  harness: "agy",
  support: "verified",
  confirmMs: 10_000,
  async discover() {
    const list = await listConversations();
    return list.filter(c => typeof c?.id === "string" && c.id).map(toPeer);
  },
  async status(peer) {
    const c = await getConversation(peer.id);
    if (!c) return readBridgeSocket() || directEnv() ? "gone" : "unknown";
    return mapStatus(c.state?.runState);
  },
  async deliver(peer, text) {
    const before = await getConversation(peer.id).catch(() => undefined);
    sentBefore.set(peer.id, Date.parse(before?.state?.updateTime ?? "") || 0);
    if (readBridgeSocket()) {
      try {
        const res = await bridgeCall({ op: "send", id: peer.id, text }, 30_000);
        if (res?.ok) return { ok: true };
        return { ok: false, detail: `agy sidecar send failed: ${res?.error ?? "no reply"}` };
      } catch (e: any) {
        return { ok: false, detail: `agy sidecar failed: ${e?.message ?? e}` };
      }
    }
    if (directEnv()) return await deliverDirect(peer.id, text);
    return { ok: false, detail: "Antigravity sidecar bridge is not running" };
  },
  async turnStartedSince(peer, since) {
    const c = await getConversation(peer.id);
    if (!c) return false;
    if (mapStatus(c.state?.runState) === "busy") return true;
    const updated = Date.parse(c.state?.updateTime ?? "") || 0;
    const prev = sentBefore.get(peer.id) ?? 0;
    return updated > prev && updated >= since;
  },
};
