import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { x as extract } from "tar";

const resolve = createRequire(import.meta.url).resolve;
const output = "src-tauri/resources/phone-native";
const lock = JSON.parse(readFileSync("../../package-lock.json", "utf8"));
const platform = process.argv.includes("--windows") ? "win32-x64-msvc" : ({
  win32: `win32-${process.arch}-msvc`, linux: `linux-${process.arch}-gnu`, darwin: `darwin-${process.arch}`,
})[process.platform];
const nativePackage = `@node-datachannel/${platform}`;
const native = lock.packages[`node_modules/${nativePackage}`];
if (!native) throw new Error(`No locked WebRTC binary for ${platform}`);
mkdirSync(output, { recursive: true });
let installed;
try { installed = resolve(nativePackage); } catch { /* Install the target binary from the lockfile on a cross-build. */ }
if (installed) {
  copyFileSync(installed, join(output, "node_datachannel.node"));
} else {
  const url = new URL(native.resolved);
  if (url.origin !== "https://registry.npmjs.org" || !native.integrity.startsWith("sha512-")) throw new Error("Unexpected WebRTC binary source");
  mkdirSync(".cache", { recursive: true });
  const archive = join(".cache", `${platform}-${native.version}.tgz`);
  if (!existsSync(archive)) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error("Could not download the Windows WebRTC binary");
    const bytes = Buffer.from(await response.arrayBuffer());
    verify(bytes);
    writeFileSync(archive, bytes);
  }
  verify(readFileSync(archive));
  await extract({ file: archive, cwd: output, strip: 1 }, ["package/node_datachannel.node"]);
}
for (const dependency of ["node-datachannel", "web-push"]) {
  copyFileSync(new URL(`../../node_modules/${dependency}/LICENSE`, import.meta.url), join(output, `LICENSE-${dependency}`));
}

function verify(bytes) {
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== native.integrity) {
    throw new Error("WebRTC package integrity mismatch");
  }
}

await build({
  entryPoints: ["../../packages/core/src/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "src-tauri/resources/core.mjs",
  external: ["bufferutil", "utf-8-validate", "node-datachannel"],
  define: {
    "process.env.YOUHANESS_GITHUB_CLIENT_ID": JSON.stringify(process.env.YOUHANESS_GITHUB_CLIENT_ID ?? ""),
    "process.env.YOUHANESS_GITHUB_APP_CLIENT_ID": JSON.stringify(process.env.YOUHANESS_GITHUB_APP_CLIENT_ID ?? "Iv23ctp4NkntHbKUWMjY"),
    "process.env.YOUHANESS_GITHUB_APP_SLUG": JSON.stringify(process.env.YOUHANESS_GITHUB_APP_SLUG ?? "youhaness"),
    "process.env.YOUHANESS_COMPILED_PWA_URL": JSON.stringify(process.env.YOUHANESS_PWA_URL ?? ""),
  },
  banner: { js: "import { createRequire as createBundledRequire } from 'node:module'; const require = createBundledRequire(import.meta.url);" },
});
