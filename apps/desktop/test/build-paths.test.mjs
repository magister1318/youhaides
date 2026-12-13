import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("../build-paths.mjs", import.meta.url));

test("release remaps paths with spaces and retains existing Rust flags", () => {
  const cache = join(tmpdir(), "test build", "cargo");
  const flags = execFileSync(process.execPath, [script], {
    env: { ...process.env, CARGO_HOME: cache, CARGO_ENCODED_RUSTFLAGS: "-C\x1fdebuginfo=0" },
    encoding: "utf8",
  }).split("\x1f");
  assert.deepEqual(flags.slice(0, 2), ["-C", "debuginfo=0"]);
  assert.ok(flags.includes("--remap-path-prefix=" + cache + "=cargo"));
});

test("release rejects both native and UTF-16 private paths in the application", () => {
  const cache = mkdtempSync(join(tmpdir(), "test-build-"));
  const file = join(cache, "fixture");
  const run = () => execFileSync(process.execPath, [script, file], {
    env: { ...process.env, CARGO_HOME: cache }, encoding: "utf8", stdio: "pipe",
  });
  writeFileSync(file, "cargo/registry");
  assert.match(run(), /passed/);
  writeFileSync(file, cache);
  assert.throws(run, /private build path/);
  writeFileSync(file, Buffer.from(cache, "utf16le"));
  assert.throws(run, /private build path/);
});
