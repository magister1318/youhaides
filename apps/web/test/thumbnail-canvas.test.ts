import assert from "node:assert/strict";
import { test } from "node:test";
import { drawThumbnail } from "../src/thumbnailCanvas.ts";

test("thumbnail encoding lowers quality to the byte target and falls back when WebP is unsupported", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "OffscreenCanvas", original);
    else delete (globalThis as any).OffscreenCanvas;
  });
  for (const webp of ["supported", "png", "throws"] as const) {
    const calls: Array<{ type: string; quality: number }> = [];
    Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: class {
      getContext() { return { fillRect() {}, drawImage() {} }; }
      async convertToBlob(options: { type: string; quality: number }) {
        calls.push(options);
        if (options.type === "image/webp" && webp === "throws") throw new Error("Unsupported format");
        if (options.type === "image/webp" && webp === "png") return new Blob(["png"], { type: "image/png" });
        return new Blob([new Uint8Array(options.quality > 0.46 ? 60_000 : 59_999)], { type: options.type });
      }
    } });
    const blob = await drawThumbnail({} as CanvasImageSource, 3000, 2000);
    assert.equal(blob?.type, webp === "supported" ? "image/webp" : "image/jpeg");
    assert.equal(blob?.size, 59_999);
    const attempts = calls.filter((c) => c.type === blob!.type).map((c) => c.quality);
    assert.deepEqual(attempts, [0.82, 0.7, 0.58, 0.46]);
  }
});
