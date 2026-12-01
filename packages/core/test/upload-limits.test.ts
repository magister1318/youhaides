import assert from "node:assert/strict";
import { test } from "node:test";
import { base64Size, checkUploadSizes, MAX_STORAGE_BUDGET, MESSAGE_UPLOAD_LIMIT, storageBudget, UPLOAD_LIMIT } from "../src/files.ts";

test("file and message limits accept their boundary and reject invalid sizes", () => {
  assert.doesNotThrow(() => checkUploadSizes([UPLOAD_LIMIT, UPLOAD_LIMIT, MESSAGE_UPLOAD_LIMIT - 2 * UPLOAD_LIMIT]));
  assert.throws(() => checkUploadSizes([UPLOAD_LIMIT + 1]), /500MB/);
  assert.throws(() => checkUploadSizes([UPLOAD_LIMIT, UPLOAD_LIMIT, 25 * 1024 * 1024]), /1GB/);
  for (const n of [NaN, Infinity, -1, 0.5]) assert.throws(() => checkUploadSizes([n]));
  assert.equal(storageBudget(MAX_STORAGE_BUDGET), 9_500_000_000);
  for (const n of [10_000_000_000, NaN, 0]) assert.throws(() => storageBudget(n), /9.5GB/);
});

test("base64 size handles padding without decoding the file", () => {
  for (let n = 0; n < 10; n++) assert.equal(base64Size(Buffer.alloc(n).toString("base64")), n);
});
