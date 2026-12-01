import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import desktop from "../desktop/package.json" with { type: "json" };

// The build's runner loader avoids esbuild walking outside restricted Windows workspaces.
export default defineConfig({
  plugins: [react()],
  // The web app ships with the desktop release of the same version.
  define: { __ADE_VERSION__: JSON.stringify(desktop.version) },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: "ws://127.0.0.1:4517", ws: true },
      "/api": { target: "http://127.0.0.1:4517" },
      "/files": { target: "http://127.0.0.1:4517" },
      "/thread-files": { target: "http://127.0.0.1:4517" },
      "/shared-files": { target: "http://127.0.0.1:4517" },
    },
  },
});
