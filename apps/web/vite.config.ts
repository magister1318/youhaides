import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import desktop from "../desktop/package.json" with { type: "json" };

// The build's runner loader avoids esbuild walking outside restricted Windows workspaces.
const corePort = Number(process.env.YOUHANESS_PORT ?? 4517);

export default defineConfig({
  plugins: [react()],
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
});
