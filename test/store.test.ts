import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import { tempHome } from "./helpers.js";
import { newId, saveMessage, getMessage, listMessagesFor, markRead } from "../src/store.js";
import type { Message } from "../src/types.js";

const msg = (to: string, body: string): Message => ({
  id: newId(), from: { harness: "human", id: "test" }, to: { harness: "pi", id: to },
  body, hop: 1, createdAt: new Date().toISOString(), wake: true,
});

test("saveMessage round-trips and is owner-only", () => {
  const home = tempHome();
  const m = msg("a", "hello");
  saveMessage(m);
  assert.deepEqual(getMessage(m.id), m);
  assert.equal(statSync(join(home, "messages", `${m.id}.json`)).mode & 0o777, 0o600);
  assert.match(m.id, /^m_[0-9a-z]{10}$/);
});

test("listMessagesFor filters by recipient and unread", () => {
  tempHome();
  const a1 = msg("a", "one"), b1 = msg("b", "x"), a2 = msg("a", "two");
  a2.createdAt = new Date(Date.now() + 1000).toISOString();
  [a1, b1, a2].forEach(saveMessage);
  const ref = { harness: "pi" as const, id: "a" };
  assert.deepEqual(listMessagesFor(ref, { unreadOnly: true }).map(m => m.body), ["one", "two"]);
  markRead(ref, [a1.id]);
  assert.deepEqual(listMessagesFor(ref, { unreadOnly: true }).map(m => m.body), ["two"]);
  assert.equal(listMessagesFor(ref, { unreadOnly: false }).length, 2);
});
