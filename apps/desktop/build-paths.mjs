// Rust embeds crate source paths in diagnostics even with release symbols stripped.
// Map the builder's home, workspace and any custom cargo cache to neutral labels.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const roots = new Map([
  [homedir(), "build-home"],
  [fileURLToPath(new URL("../..", import.meta.url)), "workspace"],
]);
if (process.env.CARGO_HOME) roots.set(resolve(process.env.CARGO_HOME), "cargo");
const replacements = new Map();
for (const [path, label] of roots) {
  const native = resolve(path);
  if (native.endsWith(sep)) continue;
  replacements.set(native, label);
  replacements.set(native.replaceAll("\\", "/"), label);
}

if (process.argv[2]) {
  const application = readFileSync(process.argv[2]);
  for (const path of replacements.keys()) {
    if (application.includes(path) || application.includes(Buffer.from(path, "utf16le"))) {
      throw new Error("Desktop binary contains a private build path. Release stopped.");
    }
  }
  console.log("Desktop build path check passed.");
} else {
  // The Cargo separator preserves spaces in user and checkout names.
  const existing = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ??
    (process.env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean);
  const remap = [...replacements].map(([path, label]) => "--remap-path-prefix=" + path + "=" + label);
  process.stdout.write([...existing, ...remap].join("\x1f"));
}
