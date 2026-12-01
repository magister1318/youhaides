import { build } from "esbuild";

await build({
  entryPoints: ["../../packages/core/src/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "src-tauri/resources/core.mjs",
  external: ["bufferutil", "utf-8-validate"],
  define: { "process.env.YOUHANESS_GITHUB_CLIENT_ID": JSON.stringify(process.env.YOUHANESS_GITHUB_CLIENT_ID ?? "") },
  banner: { js: "import { createRequire as createBundledRequire } from 'node:module'; const require = createBundledRequire(import.meta.url);" },
});
