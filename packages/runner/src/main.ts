#!/usr/bin/env -S node --import tsx
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "../../core/src/codex/appServer.ts";
import { LocalHost } from "../../core/src/host-local.ts";
import { TESTED_CODEX_VERSION } from "../../core/src/types.ts";
import { CodexUpdater, compareVersions } from "./codexUpdate.ts";
import { pair, Runner } from "./runner.ts";

/**
 * ade-runner: connects this PC to the ADE hub.
 *   ade-runner [--hub https://ade.aiytn.net] [--name "My PC"] [--mock]
 * The first run shows a code to type into ADE ("PC 추가"); the token it gets is kept in
 * ~/.ade/runner.json. Codex and its ChatGPT sign-in never leave this PC.
 */
const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const dataDir = resolve(process.env.ADE_DATA_DIR ?? join(homedir(), ".ade"));
const configFile = join(dataDir, "runner.json");
const saved = existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) : {};
const hub: string = arg("hub") ?? process.env.ADE_HUB ?? saved.hub ?? "https://ade.aiytn.net";
const name: string = arg("name") ?? saved.name ?? hostname();
const mock = process.argv.includes("--mock") || !!process.env.ADE_CODEX_MOCK;
/** For the desktop app: one machine-readable line per state change, beside the human-readable output. */
const status = (state: string, extra: Record<string, unknown> = {}) => {
  if (process.env.ADE_STATUS_LINES) console.log(`@@ade ${JSON.stringify({ state, ...extra })}`);
};

let token: string | undefined = saved.hub === hub ? saved.token : undefined;
if (!token || process.argv.includes("--pair")) {
  const result = await pair(hub, name, (code, minutes) => {
    status("pairing", { code });
    console.log(`\nADE(${hub})의 PC 창에서 "PC 추가"를 누르고 이 코드를 입력하세요:  ${code}\n(${Math.round(minutes / 60)}시간 동안 유효)\n`);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "pairing-code.txt"), `${code}\n`);
  });
  token = result.token;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(configFile, JSON.stringify({ hub, name, runnerId: result.runnerId, token }, null, 2), { mode: 0o600 });
  console.log("이 PC를 ADE에 추가했습니다.");
  rmSync(join(dataDir, "pairing-code.txt"), { force: true });
}

const updater = new CodexUpdater({ dataDir, log: (line) => console.log(line) });
/** ADE installs and updates Codex itself unless a binary was given or this is a mock run. */
const managed = !mock && !process.env.ADE_CODEX_BIN && process.env.ADE_CODEX_AUTOUPDATE !== "0";

/** Starts one app-server; rejects when it stops before answering. */
/** The binary the running app-server was started from. */
let runningBin: string | null = null;

async function launch(command: string[]): Promise<CodexAppServer> {
  const server = new CodexAppServer({ command });
  server.on("stderr", (d: string) => process.env.ADE_DEBUG && process.stderr.write(d));
  let stopped: (err: Error) => void = () => {};
  const early = new Promise<never>((_, reject) => (stopped = reject));
  const onExit = ({ code, error }: { code: number | null; error?: string }) => stopped(new Error(error ?? `exit ${code}`));
  server.on("exit", onExit);
  try {
    await Promise.race([server.start(), early]);
    runningBin = command[0] ?? null;
    return server;
  } finally {
    server.off("exit", onExit);
  }
}

async function startCodex(): Promise<CodexAppServer> {
  if (mock) return launch([process.execPath, "--import", "tsx", join(here, "../../core/test/mock-app-server.ts")]);
  if (!managed) return launch((process.env.ADE_CODEX_BIN ?? "codex app-server").split(" "));
  const own = updater.current();
  if (own) {
    try {
      return await launch([own.bin, "app-server"]);
    } catch (err) {
      console.error(`ADE가 설치한 Codex ${own.version}을(를) 시작하지 못했습니다: ${err instanceof Error ? err.message : err}`);
    }
  }
  try {
    return await launch(["codex", "app-server"]);
  } catch {
    // No Codex on this PC (or it does not start): install ADE's own copy.
    status("installing-codex");
    console.log("이 PC에 Codex가 없어 설치합니다. 몇 분 걸릴 수 있습니다.");
    const installed = await updater.update(null);
    if (!installed) throw new Error("Codex를 설치하지 못했습니다");
    return launch([installed.bin, "app-server"]);
  }
}

let codex: CodexAppServer;
try {
  codex = await startCodex();
} catch (err) {
  console.error(`codex app-server를 시작하지 못했습니다: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
const onCodexExit = ({ code }: { code: number | null }) => {
  console.error(`codex app-server exited (${code}). Is Codex installed? npm i -g @openai/codex`);
  process.exit(1);
};
codex.on("exit", onCodexExit);
if (codex.version && compareVersions(codex.version, TESTED_CODEX_VERSION) < 0) {
  console.warn(`Codex ${codex.version} is installed; ADE was tested with ${TESTED_CODEX_VERSION}.`);
}

const host = new LocalHost(dataDir);
const runner = new Runner({ hub, token, name, codex, host, appVersion: process.env.ADE_APP_VERSION });
runner.on("status", (s: string) => status(s));
runner.on("status", (s: string) => console.log(`${new Date().toLocaleTimeString()} hub ${s === "connected" ? "연결됨" : "연결 끊김, 다시 연결합니다"}`));
runner.on("error", (err: Error) => process.env.ADE_DEBUG && console.error(err.message));
runner.on("unauthorized", () => {
  status("unauthorized");
  console.error("허브가 이 PC를 모릅니다(삭제되었거나 토큰이 바뀜). --pair 로 다시 추가하세요.");
  process.exit(2);
});
runner.on("replaced", () => {
  status("replaced");
  console.error("이 PC의 다른 러너(예: 데스크톱 앱)가 연결되어 여기는 멈춥니다.");
  codex.stop();
  process.exit(3);
});
runner.start();

if (managed) {
  // Turns running in this app-server: Codex is swapped only when none are.
  const turns = new Set<string>();
  let lastTurnActivity = 0;
  codex.on("notification", (n: { method: string; params?: any }) => {
    if (!n.method.startsWith("turn/") && !n.method.startsWith("item/")) return;
    lastTurnActivity = Date.now();
    const id = n.params?.turn?.id;
    if (n.method === "turn/started" && id) turns.add(id);
    if (n.method === "turn/completed" && id) turns.delete(id);
  });
  const idle = () => {
    const quiet = Date.now() - lastTurnActivity;
    // A turn that never said it ended does not hold Codex back forever.
    return quiet > 60_000 && (turns.size === 0 || quiet > 2 * 3600_000);
  };

  let waiting: NodeJS.Timeout | undefined;
  /** Restarts into the new Codex once nothing is running. The desktop app starts the runner again. */
  const switchWhenIdle = (version: string) => {
    if (!process.env.ADE_APP_VERSION) {
      console.log(`Codex ${version}을(를) 설치했습니다. 러너를 다시 시작하면 씁니다.`);
      return;
    }
    if (waiting) return;
    console.log(`Codex ${version}을(를) 설치했습니다. 진행 중인 작업이 없을 때 바꿉니다.`);
    waiting = setInterval(() => {
      if (!idle()) return;
      clearInterval(waiting);
      console.log(`Codex ${version}(으)로 바꾸려고 러너를 다시 시작합니다.`);
      status("restarting");
      runner.stop();
      codex.off("exit", onCodexExit);
      codex.stop();
      setTimeout(() => process.exit(0), 500);
    }, 15_000);
  };

  /** Looks for a newer Codex; installs it in the background and switches when idle. */
  const check = async (): Promise<{ running: string | null; latest: string }> => {
    const latest = await updater.latestVersion();
    if (!codex.version || compareVersions(latest, codex.version) > 0) {
      updater
        .update(codex.version)
        .then((m) => m && codex.version && compareVersions(m.version, codex.version) > 0 && switchWhenIdle(m.version))
        .catch((err) => {
          console.error(`Codex 업데이트 실패: ${err instanceof Error ? err.message : err}`);
          // Try again sooner than the next 6-hour check.
          setTimeout(quietCheck, 30 * 60_000).unref();
        });
    }
    return { running: codex.version, latest };
  };
  host.codexUpdate = check;
  updater.cleanup(runningBin);
  function quietCheck() {
    return check().catch((err) => console.error(`Codex 업데이트 확인 실패: ${err instanceof Error ? err.message : err}`));
  }
  setTimeout(quietCheck, 2 * 60_000).unref();
  setInterval(quietCheck, 6 * 3600_000).unref();
}
console.log(`ADE runner: ${name} → ${hub}${mock ? " (MOCK codex)" : ""}`);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    runner.stop();
    codex.stop();
    process.exit(0);
  });
}
