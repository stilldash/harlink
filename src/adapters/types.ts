import type { Harness, Peer, PeerStatus, Support } from "../types.js";

export interface DeliverResult {
  ok: boolean;
  detail?: string;
}

/**
 * One file per harness. `discover` returns live sessions only; `deliver` makes the
 * harness's own wake call; `status` lets the core confirm that a turn really started.
 */
export interface Adapter {
  harness: Exclude<Harness, "human">;
  support: Support;
  discover(): Promise<Peer[]>;
  status(peer: Peer): Promise<PeerStatus>;
  deliver(peer: Peer, text: string): Promise<DeliverResult>;
}
