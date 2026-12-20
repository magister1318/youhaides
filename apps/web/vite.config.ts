import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import desktop from "../desktop/package.json" with { type: "json" };

// The build's runner loader avoids esbuild walking outside restricted Windows workspaces.
const corePort = Number(process.env.YOUHANESS_PORT ?? 4517);

export default defineConfig(({ mode }) => ({
  base: mode === "remote" ? remoteBase() : "/",
  build: { outDir: mode === "remote" ? "dist-remote" : "dist" },
  plugins: [react(), {
    // Each build changes the service workers' bytes, so installed apps see a deploy as an update.
    // The hash covers index.html, which names every hashed script and stylesheet: an identical
    // build keeps the same workers.
    name: "youhaness-worker-version",
    apply: "build",
    async writeBundle({ dir }) {
      const out = dir!;
      const version = createHash("sha256").update(await readFile(resolve(out, "index.html"))).digest("hex").slice(0, 16);
      for (const name of ["sw.js", "remote-sw.js"]) {
        const file = resolve(out, name);
        if (!existsSync(file)) continue;
        const source = (await readFile(file, "utf8")).replace(/^\/\/ Youhaness build [0-9a-f]+\n/, "");
        await writeFile(file, `// Youhaness build ${version}\n${source}`);
      }
    },
  }, {
    name: "youhaness-remote-shell",
    transformIndexHtml(html) {
      if (mode !== "remote") return html;
      return {
        html: html.replace("manifest.webmanifest", "remote.webmanifest"),
        tags: [{ tag: "meta", attrs: { name: "referrer", content: "no-referrer" }, injectTo: "head-prepend" }],
      };
    },
  }],
  // The web app ships with the desktop release of the same version.
  define: { __YOUHANESS_VERSION__: JSON.stringify(desktop.version) },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "^/\\?token=": { target: `http://127.0.0.1:${corePort}` },
      "/health": { target: `http://127.0.0.1:${corePort}` },
      "/ws": { target: `ws://127.0.0.1:${corePort}`, ws: true },
      "/api": { target: `http://127.0.0.1:${corePort}` },
      "/files": { target: `http://127.0.0.1:${corePort}` },
      "/thread-files": { target: `http://127.0.0.1:${corePort}` },
      "/shared-files": { target: `http://127.0.0.1:${corePort}` },
    },
  },
}));

function remoteBase() {
  const url = process.env.YOUHANESS_PWA_URL?.trim();
  const path = url ? new URL(url).pathname : "/youhaides/";
  return path.endsWith("/") ? path : path + "/";
}
