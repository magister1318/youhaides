import { APP_VERSION } from "./version.ts";
import { ClaudeCli } from "./acp/claude.ts";
import { LocalAcpEngine } from "./acp/local.ts";
import { Backups } from "./backup/service.ts";
import { randomBytes } from "node:crypto";
import { getLocale, setLocale, t } from "./i18n.ts";
import { systemLocale } from "./preferences.ts";
import { once } from "node:events";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "./codex/appServer.ts";
import { CodexUpdater, compareVersions } from "./codexUpdate.ts";
import { forwardDesktopEvents } from "./desktop-events.ts";
import { LOCAL_RUNNER } from "./orchestrator.ts";
import { createLocalOrchestrator } from "./local.ts";
import { startUiServer } from "./server.ts";
import { TESTED_CODEX_VERSION } from "./types.ts";
import { PhoneService } from "./phone/service.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.YOUHANESS_DATA_DIR ?? join(homedir(), ".youhaness"));
const port = Number(process.env.YOUHANESS_PORT ?? 4517);
const desktop = process.argv.includes("--desktop");
const throughVite = process.argv.includes("--vite");
const suppliedToken = process.env.YOUHANESS_TOKEN;
delete process.env.YOUHANESS_TOKEN; // The launch token must never reach Codex or its tools.
if (desktop && !suppliedToken) throw new Error("Missing desktop access token");
const token = suppliedToken ?? randomBytes(32).toString("base64url");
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
      console.error(t("core.codex_start_failed", { version: installed.version }));
    }
  }
  try {
    return await launch(["codex", "app-server"]);
  } catch {
    console.log(t("core.codex_installing", { version: TESTED_CODEX_VERSION }));
    orch.setCodexStatus({ state: "installing", version: TESTED_CODEX_VERSION });
    const pinned = await updater.install(TESTED_CODEX_VERSION);
    return launch([pinned.bin, "app-server"]);
  }
}

const claude = new LocalAcpEngine(undefined, new ClaudeCli(mock ? [process.execPath, join(here, "../test/mock-claude.mjs")] : undefined));
const agy = mock ? undefined : new LocalAcpEngine();
/** Says why the app cannot start, on the desktop's start page too, and ends. */
async function cannotStart(error: unknown): Promise<never> {
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  // Pipes are written asynchronously on Windows; exiting first would lose the line.
  if (desktop) await new Promise((done) => process.stdout.write(`@@youhaness-fatal ${JSON.stringify(message)}\n`, done));
  process.exit(1);
}

setLocale(systemLocale(process.env.YOUHANESS_SYSTEM_LOCALE ?? Intl.DateTimeFormat().resolvedOptions().locale));
const { orch, host } = await createLocalOrchestrator(null, { agy, claude, dataDir, model: process.env.YOUHANESS_MODEL }).catch(cannotStart);
let codex: CodexAppServer | undefined;
let starting: Promise<void> | undefined;
orch.setCodexStatus({ state: "starting" });

function ensureCodex(): Promise<void> {
  if (starting) return starting;
  starting = (async () => {
    try {
      if (codex) {
        await orch.refreshAccount(LOCAL_RUNNER);
        if (host.codexUpdate) await host.codexUpdate();
        return;
      }
      orch.setCodexStatus({ state: "starting" });
      codex = await startCodex();
      codex.on("exit", ({ code }: { code: number | null }) => {
        console.error(`codex app-server exited (${code})`);
        void stop(1);
      });
      await orch.connectRunner(LOCAL_RUNNER, { codex, host, fresh: true, name: t("local.this_pc"), appVersion: process.env.YOUHANESS_APP_VERSION });
      orch.setCodexStatus({ state: "ready", version: codex.version ?? undefined });
      if (managed) manageUpdates(codex);
    } catch (error) {
      if (!codex) {
        orch.setCodexStatus({ state: "failed" });
        if (agy) orch.enableLocalHost(host, t("local.this_pc"));
      }
      console.error("Could not initialize or refresh Codex:", error instanceof Error ? error.message : String(error));
      throw new Error(t("core.check_codex_failed"));
    } finally {
      starting = undefined;
    }
  })();
  return starting;
}
orch.checkCodex = ensureCodex;

let stopping = false;
const stop = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  await phone.stop();
  orch.store.flush();
  agy?.close();
  claude?.close();
  codex?.stop();
  process.exit(code);
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void stop());
if (desktop) {
  // The desktop process owns this pipe. EOF also arrives when it exits unexpectedly.
  process.stdin.once("end", stop);
  process.stdin.resume();
}
setInterval(() => orch.refreshUsage().catch(() => {}), 5 * 60_000).unref();

function manageUpdates(codex: CodexAppServer): void {
  updater.cleanup(runningBin);
  let lastActivity = Date.now();
  codex.on("notification", ({ method }: { method: string }) => {
    if (method.startsWith("turn/") || method.startsWith("item/")) lastActivity = Date.now();
  });
  let pendingSwitch: NodeJS.Timeout | undefined;
  const reportUpdateError = (error: unknown) => console.error(t("core.check_codex_failed"), error);
  const check = async () => {
    const latest = await updater.latestVersion();
    orch.setCodexStatus({ state: "ready", version: codex.version ?? undefined, latest });
    if (!codex.version || compareVersions(latest, codex.version) > 0) {
      void updater.update(codex.version, latest).then((installed) => {
        if (!installed || pendingSwitch || (codex.version && compareVersions(installed.version, codex.version) <= 0)) return;
        console.log(t("core.codex_applies_when_idle", { version: installed.version }));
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

const backup = new Backups(orch, host, !mock);
const mockGitHub = mock && process.env.YOUHANESS_MOCK_GITHUB_URL;
const mockOrigin = mockGitHub && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(mockGitHub) ? mockGitHub : undefined;
const mockStun = mock && process.env.YOUHANESS_MOCK_STUN;
const phone = new PhoneService({ dataDir, orch, token, version: APP_VERSION, testRtc: mock,
  testStun: mockStun && /^stun:127\.0\.0\.1:\d{1,5}$/.test(mockStun) ? mockStun : undefined,
  ...(mock ? {
    clientId: mockOrigin ? undefined : "",
    fetcher: ((input, init) => {
      if (!mockOrigin) throw new Error("Mock mode has no GitHub server");
      const url = new URL(String(input));
      return fetch(mockOrigin + url.pathname + url.search, init);
    }) as typeof fetch,
    cli: async () => mockOrigin ? "mock_github_cli_fixture_credential" : undefined,
  } : {}),
});
const server = startUiServer(orch, { port, host, token, backup, phone, staticDir: bundled ? join(here, "web") : join(here, "../../../apps/web/dist") });
try {
  await once(server, "listening");
} catch (error) {
  if (!desktop || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
const address = server.address();
if (!address || typeof address === "string") throw new Error("Local server did not bind a port");
phone.start(address.port);
if (desktop) {
  const announceLocale = (locale: string) => console.log(`@@youhaness-locale ${locale}`);
  orch.on("locale", announceLocale);
  announceLocale(getLocale());
  console.log(`@@youhaness-ready ${address.port}`);
} else if (!suppliedToken) {
  console.log(`http://127.0.0.1:${throughVite ? 5173 : address.port}/?token=${token}`);
}

forwardDesktopEvents(orch, desktop ? console.log : undefined);
backup.startSchedule();
void ensureCodex().catch(() => {});
