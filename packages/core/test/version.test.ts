import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("every package and desktop file carries the same version", () => {
  const script = fileURLToPath(new URL("../../../scripts/set-version.mjs", import.meta.url));
  assert.match(execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" }), /everywhere/);
});
