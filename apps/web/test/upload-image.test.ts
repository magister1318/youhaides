import assert from "node:assert/strict";
import { test } from "node:test";
import { isHeic, jpegName, photoSize, preparePhoto } from "../src/uploadImage.ts";

test("HEIC/HEIF detection uses either the name or MIME type", () => {
  for (const file of [{ name: "IMG.HEIC" }, { name: "image.heif", type: "application/octet-stream" }, { name: "photo", type: "image/heic" }, { name: "photo.jpg", type: "image/heif-sequence" }, { name: "photo", type: "IMAGE/HEIC; charset=binary" }]) assert.equal(isHeic(file), true);
  for (const file of [{ name: "image.jpg", type: "image/jpeg" }, { name: "heic.txt" }, { name: "image.heic.zip" }]) assert.equal(isHeic(file), false);
  assert.equal(jpegName("IMG.HEIC"), "IMG.jpg");
  assert.equal(jpegName("사진"), "사진.jpg");
});

test("photo dimensions keep aspect ratio without enlarging, capped at 4096", () => {
  assert.deepEqual(photoSize(8000, 6000), { width: 4096, height: 3072 });
  assert.deepEqual(photoSize(3000, 6000), { width: 2048, height: 4096 });
  assert.deepEqual(photoSize(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(photoSize(1, 9000), { width: 1, height: 4096 });
  for (const n of [0, -1, NaN, Infinity]) assert.throws(() => photoSize(n, 10));
});

test("a browser unable to decode HEIC preserves the original", async () => {
  const file = new File(["original"], "photo.heic", { type: "image/heic" });
  assert.equal(await preparePhoto(file), file);
});

test("a decodable HEIC becomes a JPEG at quality 0.9 and releases its bitmap", async (t) => {
  let closed = false;
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args: unknown[]) => assert.deepEqual(args.slice(1), [0, 0, 4096, 3072]) }), toBlob: (resolve: (blob: Blob) => void, type: string, quality: number) => {
    assert.equal(type, "image/jpeg"); assert.equal(quality, 0.9); resolve(new Blob(["jpeg"], { type }));
  } };
  const previous = ["document", "createImageBitmap"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => { for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as any)[key]; } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => ({ width: 8000, height: 6000, close: () => { closed = true; } }) });
  const result = await preparePhoto(new File(["heic"], "사진.HEIC", { type: "image/heic", lastModified: 42 }));
  assert.equal(result.name, "사진.jpg"); assert.equal(result.type, "image/jpeg"); assert.equal(result.lastModified, 42);
  assert.equal(await result.text(), "jpeg"); assert.equal(closed, true);
});
