import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";

function fixture(t) {
  const root = resolve(desktop, ".cache");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "runtime-test-"));
  t.after(() => {
    assert.ok(resolve(dir).startsWith(root + sep));
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "src-tauri"));
  copyFileSync(join(desktop, "release.sh"), join(dir, "release.sh"));
  writeFileSync(join(dir, "src-tauri/tauri.conf.json"), '{"version":"0.0.1"}');
  const bytes = "test runtime bytes";
  const cache = join(dir, ".cache/node-v22.23.5-win-x64");
  writeFileSync(join(dir, "node-runtime.json"), JSON.stringify({ version: "22.23.5", winX64Sha256: createHash("sha256").update(bytes).digest("hex") }));
  // A shell function substitutes transport only. The real release script verifies hashes,
  // caches and copies resources; its installer/publish branch must never be reached.
  const transport = `
curl() {
  printf 'download\\n' >> calls
  local dest="" last=""
  for arg in "$@"; do
    if [[ "$last" == "-o" ]]; then dest="$arg"; fi
    last="$arg"
  done
  if [[ "$dest" == *LICENSE.part ]]; then printf 'test license' > "$dest";
  else printf '%s' "\${TEST_NODE_BYTES}" > "$dest"; fi
}
export -f curl
exec bash release.sh --prepare-node
`;
  const run = (content = bytes) => execFileSync(bash, ["-c", transport], { cwd: dir, env: { ...process.env, TEST_NODE_BYTES: content }, encoding: "utf8", stdio: "pipe" });
  return { dir, cache, bytes, run };
}

test("release prepares verified Node and license, then verifies and reuses the cache", (t) => {
  const f = fixture(t);
  f.run();
  assert.equal(readFileSync(join(f.dir, "src-tauri/resources/node/node.exe"), "utf8"), f.bytes);
  assert.equal(readFileSync(join(f.dir, "src-tauri/resources/node/LICENSE"), "utf8"), "test license");
  assert.equal(readFileSync(join(f.dir, "calls"), "utf8").trim().split("\n").length, 2);
  f.run("corrupt network data");
  assert.equal(readFileSync(join(f.dir, "calls"), "utf8").trim().split("\n").length, 2, "cache hits do not download again");
});

test("release fails closed on a bad download and removes its partial executable", (t) => {
  const f = fixture(t);
  assert.throws(() => f.run("wrong bytes"), /Node SHA-256 mismatch/);
  assert.equal(existsSync(join(f.cache, "node.exe")), false);
  assert.equal(existsSync(join(f.cache, "node.exe.part")), false);
  assert.equal(existsSync(join(f.dir, "src-tauri/resources/node/node.exe")), false);
});

test("release refuses a corrupt cached runtime before bundling", (t) => {
  const f = fixture(t);
  mkdirSync(f.cache, { recursive: true });
  writeFileSync(join(f.cache, "node.exe"), "corrupt cache");
  assert.throws(() => f.run(), /Cached Node SHA-256 mismatch/);
  assert.equal(existsSync(join(f.dir, "calls")), false);
  assert.equal(existsSync(join(f.dir, "src-tauri/resources/node/node.exe")), false);
});
