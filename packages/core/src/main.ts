import { once } from "node:events";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "./codex/appServer.ts";
import { CodexUpdater, compareVersions } from "./codexUpdate.ts";
import { forwardDesktopEvents } from "./desktop-events.ts";
import { createLocalOrchestrator } from "./local.ts";
import { startUiServer } from "./server.ts";
import { TESTED_CODEX_VERSION } from "./types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.YOUHANESS_DATA_DIR ?? join(homedir(), ".youhaness"));
const port = Number(process.env.YOUHANESS_PORT ?? 4517);
const desktop = process.argv.includes("--desktop");
const bundled = import.meta.url.endsWith("/core.mjs");
const mock = !bundled && (process.argv.includes("--mock") || process.env.YOUHANESS_CODEX_MOCK === "1");
const override = process.env.YOUHANESS_CODEX_BIN;
const managed = desktop && !mock && !override && process.env.YOUHANESS_CODEX_AUTOUPDATE !== "0";
const updater = new CodexUpdater({ dataDir, log: console.log });
let runningBin: string | undefined;

async function launch(command: string[]): Promise<CodexAppServer> {
  const server = new CodexAppServer({ command, chatgptOnly: true });
  server.on("stderr", (data: string) => { if (process.env.YOUHANESS_DEBUG) process.stderr.write(data); });
  const cancel = new AbortController();
  const timeout = setTimeout(() => cancel.abort(new Error("Codex did not answer in 60 seconds")), 60_000);
  const earlyExit = once(server, "exit", { signal: cancel.signal }).then(([exit]) => {
    throw new Error(exit.error ?? `Codex exited (${exit.code})`);
  });
  try {
    await Promise.race([server.start(), earlyExit]);
    runningBin = command[0];
    return server;
  } catch (error) {
    server.stop();
    throw error;
  } finally {
    clearTimeout(timeout);
    cancel.abort();
  }
}

async function startCodex(): Promise<CodexAppServer> {
  if (mock) return launch([process.execPath, "--import", "tsx", join(here, "../test/mock-app-server.ts")]);
  if (!managed) return launch([override ?? "codex", "app-server"]);
  const installed = updater.current();
  if (installed) {
    try {
      return await launch([installed.bin, "app-server"]);
    } catch {
      console.error(`Codex ${installed.version}을(를) 시작하지 못했습니다.`);
    }
  }
  try {
    return await launch(["codex", "app-server"]);
  } catch {
    console.log(`Codex ${TESTED_CODEX_VERSION}을(를) 설치합니다.`);
    const pinned = await updater.install(TESTED_CODEX_VERSION);
    return launch([pinned.bin, "app-server"]);
  }
}

const codex = await startCodex();
codex.on("exit", ({ code }: { code: number | null }) => {
  console.error(`codex app-server exited (${code})`);
  process.exit(1);
});
const { orch, host } = await createLocalOrchestrator(codex, { dataDir, model: process.env.YOUHANESS_MODEL });
if (!mock && codex.version && compareVersions(codex.version, TESTED_CODEX_VERSION) < 0) {
  console.warn(`Codex ${codex.version} is installed; Youhaness was tested with ${TESTED_CODEX_VERSION}.`);
}

const stop = () => {
  orch.store.flush();
  codex.stop();
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
if (desktop) {
  // The desktop process owns this pipe. EOF also arrives when it exits unexpectedly.
  process.stdin.once("end", stop);
  process.stdin.resume();
}
setInterval(() => orch.refreshUsage().catch(() => {}), 5 * 60_000).unref();

if (managed) {
  updater.cleanup(runningBin);
  let lastActivity = Date.now();
  codex.on("notification", ({ method }: { method: string }) => {
    if (method.startsWith("turn/") || method.startsWith("item/")) lastActivity = Date.now();
  });
  let pendingSwitch: NodeJS.Timeout | undefined;
  const reportUpdateError = (error: unknown) => console.error("Codex 업데이트 실패:", error);
  const check = async () => {
    const latest = await updater.latestVersion();
    if (!codex.version || compareVersions(latest, codex.version) > 0) {
      void updater.update(codex.version, latest).then((installed) => {
        if (!installed || pendingSwitch || (codex.version && compareVersions(installed.version, codex.version) <= 0)) return;
        console.log(`Codex ${installed.version} 설치 완료. 작업이 끝나면 적용합니다.`);
        pendingSwitch = setInterval(() => {
          if (Date.now() - lastActivity < 60_000) return;
          const { threads, approvals } = orch.snapshot();
          if (approvals.length || threads.some((thread) => thread.state === "working" || thread.activeTurnId)) return;
          stop();
        }, 15_000).unref();
      }).catch(reportUpdateError);
    }
    return { running: codex.version, latest };
  };
  const quietCheck = () => void check().catch(reportUpdateError);
  host.codexUpdate = check;
  setTimeout(quietCheck, 2 * 60_000).unref();
  setInterval(quietCheck, 6 * 3600_000).unref();
}

const server = startUiServer(orch, { port, host, staticDir: bundled ? join(here, "web") : join(here, "../../../apps/web/dist") });
try {
  await once(server, "listening");
} catch (error) {
  if (!desktop || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
const address = server.address();
if (!address || typeof address === "string") throw new Error("Local server did not bind a port");
console.log(`Youhaness core on http://127.0.0.1:${address.port}${mock ? " (mock Codex)" : ""}`);
if (desktop) {
  console.log(`@@youhaness-ready ${address.port}`);
  forwardDesktopEvents(orch);
}
