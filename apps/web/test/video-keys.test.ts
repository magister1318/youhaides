import assert from "node:assert/strict";
import { test } from "node:test";
import { keyForPlayer } from "../src/VideoPlayer.tsx";

/** A tiny element tree with just what keyForPlayer reads. */
type Node = { nodeType: 1; cls: string; parent: Node | null; closest(sel: string): Node | null; contains(n: Node): boolean };
function node(cls: string, parent: Node | null = null): Node {
  const n: Node = {
    nodeType: 1, cls, parent,
    closest(sel) {
      const names = sel.split(",").map(s => s.trim().replace(/^\./, ""));
      for (let at: Node | null = n; at; at = at.parent) if (names.includes(at.cls)) return at;
      return null;
    },
    contains(other) { for (let at: Node | null = other; at; at = at.parent) if (at === n) return true; return false; },
  };
  return n;
}

test("player keys apply only with focus in the viewer, outside its side conversation", () => {
  const body = node("body");
  const viewer = node("viewer", body);
  const player = node("video-player", node("viewer-main", viewer));
  const control = node("btn", player);
  const side = node("viewer-side", viewer);
  const sideList = node("messages", side);
  const elsewhere = node("composer", body);
  const k = (target: Node | null) => keyForPlayer(target as unknown as EventTarget, player as unknown as Element);
  assert.equal(k(player), true);
  assert.equal(k(control), true);
  assert.equal(k(viewer), true);
  assert.equal(k(side), false);
  assert.equal(k(sideList), false);
  assert.equal(k(elsewhere), false);
  assert.equal(k(body), false);
  assert.equal(k(null), false);
});
