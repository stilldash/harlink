import { test } from "node:test";
import assert from "node:assert/strict";
import { tempHome } from "./helpers.js";
import { checkWake, recordWake } from "../src/guards.js";
import type { PeerRef } from "../src/types.js";

const A: PeerRef = { harness: "codex", id: "a" };
const B: PeerRef = { harness: "claude", id: "b" };
const H: PeerRef = { harness: "human", id: "cli" };

test("hop limit stops waking past 6", () => {
  tempHome();
  assert.equal(checkWake(A, B, "x", 6).allow, true);
  const r = checkWake(A, B, "x", 7);
  assert.equal(r.allow, false);
  assert.match(r.reason!, /hop limit/);
});

test("pair budget: 5 per 5 minutes", () => {
  tempHome();
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) { assert.equal(checkWake(A, B, `b${i}`, 1, t0 + i).allow, true); recordWake(A, B, `b${i}`, t0 + i); }
  assert.match(checkWake(A, B, "b5", 1, t0 + 10).reason!, /pair budget/);
  assert.equal(checkWake(A, B, "b5", 1, t0 + 5 * 60_000 + 10).allow, true);
});

test("receiver budget: 20 per hour across senders", () => {
  tempHome();
  const t0 = 2_000_000;
  for (let i = 0; i < 20; i++) recordWake({ harness: "pi", id: `s${i}` }, B, `x${i}`, t0 + i);
  assert.match(checkWake(A, B, "new", 1, t0 + 100).reason!, /receiver budget/);
  assert.equal(checkWake(A, B, "new", 1, t0 + 3_600_001 + 20).allow, true);
});

test("duplicate body within 60s is refused, humans exempt from budgets only", () => {
  tempHome();
  const t0 = 3_000_000;
  recordWake(H, B, "same", t0);
  assert.match(checkWake(A, B, "same", 1, t0 + 1000).reason!, /duplicate/);
  assert.equal(checkWake(A, B, "same", 1, t0 + 61_000).allow, true);
  for (let i = 0; i < 30; i++) recordWake(H, B, `h${i}`, t0 + i);
  assert.equal(checkWake(H, B, "fresh", 1, t0 + 100).allow, true);
});
