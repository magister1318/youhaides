import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "./codex/appServer.ts";
import { createLocalOrchestrator } from "./local.ts";
import { startUiServer } from "./server.ts";
import { TESTED_CODEX_VERSION } from "./types.ts";

// node:sqlite still prints an ExperimentalWarning on Node 22; it is the store, not a problem.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (!(w.name === "ExperimentalWarning" && /SQLite/.test(w.message))) console.warn(w);
});

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.ADE_DATA_DIR ?? join(homedir(), ".ade"));
const port = Number(process.env.ADE_PORT ?? 4517);

// --mock (or ADE_CODEX_MOCK=1) runs a scripted fake app-server, so the UI works without a ChatGPT login.
const mock = process.argv.includes("--mock") || !!process.env.ADE_CODEX_MOCK;
const command = mock
  ? [process.execPath, "--import", "tsx", join(here, "../test/mock-app-server.ts")]
  : (process.env.ADE_CODEX_BIN ?? "codex app-server").split(" ");

const codex = new CodexAppServer({ command });
codex.on("stderr", (d: string) => process.env.ADE_DEBUG && process.stderr.write(d));
codex.on("exit", ({ code }: { code: number | null }) => {
  console.error(`codex app-server exited (${code}). Is Codex installed? npm i -g @openai/codex`);
  process.exit(1);
});

await codex.start();
const { orch, host } = await createLocalOrchestrator(codex, { dataDir, model: process.env.ADE_MODEL });
if (codex.version && codex.version !== TESTED_CODEX_VERSION) {
  console.warn(`Codex ${codex.version} is installed; ADE was tested with ${TESTED_CODEX_VERSION}. If something breaks, tell us the version.`);
}
setInterval(() => orch.refreshUsage().catch(() => {}), 5 * 60_000).unref();
startUiServer(orch, { port, host, staticDir: join(here, "../../../apps/web/dist") });

console.log(`ADE core on http://127.0.0.1:${port}  (data: ${dataDir}${mock ? ", MOCK codex" : ""})`);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    orch.store.flush();
    codex.stop();
    process.exit(0);
  });
}
