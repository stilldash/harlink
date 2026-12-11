export type Harness = "claude" | "codex" | "pi" | "t3" | "agy" | "human";

export interface PeerRef {
  harness: Harness;
  id: string;
  name?: string;
  cwd?: string;
}

export type PeerStatus = "idle" | "busy" | "gone" | "unknown";
export type Support = "verified" | "experimental" | "community";

export interface Peer extends PeerRef {
  status: PeerStatus;
  pid?: number;
  /** Harness-specific address: a socket path or thread id. */
  address?: string;
  support: Support;
}

export type ReceiptState = "woke" | "queued" | "not_confirmed" | "stored" | "failed";

export interface Receipt {
  state: ReceiptState;
  detail?: string;
  at: string;
}

export interface Message {
  id: string;
  from: PeerRef;
  to: PeerRef;
  body: string;
  hop: number;
  inReplyTo?: string;
  createdAt: string;
  wake: boolean;
  receipt?: Receipt;
}
