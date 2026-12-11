import type { Harness, Peer } from "../types.js";
import type { Adapter } from "./types.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { pi } from "./pi.js";
import { t3 } from "./t3.js";
import { agy } from "./agy.js";

export type { Adapter, DeliverResult } from "./types.js";

/** Registered adapters. Add a harness by adding one file and one entry here. */
export const ADAPTERS: Adapter[] = [claude, codex, pi, t3, agy];

export function adapterFor(h: Harness): Adapter | undefined {
  return ADAPTERS.find(a => a.harness === h);
}

export async function discoverAll(): Promise<Peer[]> {
  const lists = await Promise.all(ADAPTERS.map(a => a.discover().catch(() => [] as Peer[])));
  return lists.flat();
}
