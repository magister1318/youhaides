import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message, Snapshot, Thread } from "../../../packages/core/src/types.ts";
import { reduceState, type YouhanessState } from "../src/useYouhaness.ts";

const msg = (n: number): Message => ({ id: `m${n}`, threadId: "t", author: "agent", text: `text ${n}`, ts: n });
const snapshot = (messages: Message[]): Snapshot => ({ runners: [], projects: [], threads: [], messages, decisions: [], approvals: [], olderMessages: ["t"] });
const initial = { messages: [], outbox: [], olderMessages: [], historyReceived: {} } as unknown as YouhanessState;

test("history replies prepend in order without replacing newer live messages or duplicating replayed rows", () => {
  let state = reduceState(initial, { type: "snapshot", snapshot: snapshot([msg(3), msg(4)]) });
  state = reduceState(state, { type: "message", message: { ...msg(3), text: "live update" } });
  state = reduceState(state, { type: "history", threadId: "t", messages: [msg(1), msg(2), msg(3)], hasMore: true });
  assert.deepEqual(state.messages.map((m) => m.id), ["m1", "m2", "m3", "m4"]);
  assert.equal(state.messages[2]!.text, "live update");
  state = reduceState(state, { type: "history", threadId: "t", messages: [msg(1), msg(2)], hasMore: false });
  assert.equal(state.messages.length, 4);
  assert.deepEqual(state.olderMessages, []);
  assert.equal(state.historyReceived.t, 2, "duplicate-only replies still settle the scroll anchor");
});

test("an empty terminal page settles loading and reconnect replaces history with a fresh recent window", () => {
  let state = reduceState(initial, { type: "snapshot", snapshot: snapshot([msg(3)]) });
  state = reduceState(state, { type: "history", threadId: "t", messages: [], hasMore: false });
  assert.equal(state.historyReceived.t, 1);
  assert.deepEqual(state.olderMessages, []);
  state = reduceState(state, { type: "history", threadId: "t", messages: [msg(1)], hasMore: false });
  state = reduceState(state, { type: "snapshot", snapshot: snapshot([msg(4), msg(5)]) });
  assert.deepEqual(state.messages.map((m) => m.id), ["m4", "m5"]);
  assert.deepEqual(state.olderMessages, ["t"]);
});

test("a transport upgrade refreshes the visible history window without inserting rows above it", () => {
  let state = reduceState(initial, { type: "snapshot", snapshot: snapshot([msg(4), msg(5)]) });
  state = reduceState(state, { type: "history", threadId: "t", messages: [msg(3)], hasMore: true });
  const updated = { ...msg(5), text: "Completed" };
  const resumed = { ...snapshot([msg(1), msg(2), updated, msg(6)]), threads: [{ id: "t" } as Thread] };
  state = reduceState(state, { type: "transportSnapshot", snapshot: resumed });
  assert.deepEqual(state.messages, [msg(3), msg(4), updated, msg(6)]);
  assert.deepEqual(state.olderMessages, ["t"]);
  assert.equal(state.historyReceived.t, 1);
});
