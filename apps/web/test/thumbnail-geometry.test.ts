import assert from "node:assert/strict";
import { test } from "node:test";
import { thumbnailGeometry } from "../src/thumbnailGeometry.ts";

test("ordinary images retain their full frame, downsize to 560 and never upscale", () => {
  assert.deepEqual(thumbnailGeometry(1200, 900), { x: 0, y: 0, cropWidth: 1200, cropHeight: 900, width: 560, height: 420 });
  assert.deepEqual(thumbnailGeometry(80, 120), { x: 0, y: 0, cropWidth: 80, cropHeight: 120, width: 80, height: 120 });
  assert.equal(thumbnailGeometry(560, 560).width, 560);
});

test("panoramas and long screenshots crop equally from both ends at the 2.2 boundary", () => {
  const wide = thumbnailGeometry(6000, 1000);
  assert.equal(wide.x, 1900);
  assert.equal(wide.y, 0);
  assert.equal(wide.cropWidth, 2200);
  assert.equal(wide.cropHeight, 1000);
  assert.deepEqual(thumbnailGeometry(1000, 6000), { x: wide.y, y: wide.x, cropWidth: wide.cropHeight, cropHeight: wide.cropWidth, width: wide.height, height: wide.width });
  assert.equal(thumbnailGeometry(2200, 1000).x, 0);
  assert.equal(thumbnailGeometry(1000, 2200).y, 0);
});

test("integer output sizes respect the side and aspect bounds, even for tiny inputs", () => {
  for (const width of [1, 2, 3, 7, 100, 559, 560, 561, 30000]) {
    for (const height of [1, 2, 3, 7, 100, 559, 560, 561, 30000]) {
      const g = thumbnailGeometry(width, height);
      assert.ok(Number.isInteger(g.width) && Number.isInteger(g.height));
      assert.ok(g.width >= 1 && g.height >= 1 && Math.max(g.width, g.height) <= 560);
      assert.ok(g.width <= width && g.height <= height);
      assert.ok(g.width / g.height >= 1 / 2.2 && g.width / g.height <= 2.2);
      assert.equal(g.x * 2 + g.cropWidth, width);
      assert.equal(g.y * 2 + g.cropHeight, height);
    }
  }
});

test("invalid decoded dimensions fail before allocating a canvas", () => {
  for (const n of [0, -1, NaN, Infinity, 0.5]) {
    assert.throws(() => thumbnailGeometry(n, 100));
    assert.throws(() => thumbnailGeometry(100, n));
  }
});
