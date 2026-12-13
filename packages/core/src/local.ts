import { t as translate } from "./i18n.ts";
import { systemLocale } from "./preferences.ts";
import { join } from "node:path";
import type { CodexClient } from "./codex/client.ts";
import { LocalHost } from "./host-local.ts";
import { ProjectMemory } from "./memory-fs.ts";
import { LOCAL_RUNNER, Orchestrator } from "./orchestrator.ts";
import { Store } from "./store.ts";
import { FileSettings } from "./settings-node.ts";
import { openBackend } from "./store-node.ts";
import { DiskFiles } from "./files-node.ts";

/** The local app: one PC (this one), data in `dataDir`. */
export async function createLocalOrchestrator(
  codex: CodexClient | null,
  opts: { claude?: import("./acp/local.ts").LocalAcpEngine; agy?: import("./acp/local.ts").LocalAcpEngine; dataDir: string; ephemeral?: boolean; model?: string; stallMs?: number; timers?: boolean },
): Promise<{ orch: Orchestrator; host: LocalHost }> {
  const orch = new Orchestrator({
    store: new Store(opts.ephemeral ? null : openBackend(opts.dataDir)),
    thumbnailFiles: new DiskFiles(join(opts.dataDir, "thumbnails")),
    memory: (projectId) => new ProjectMemory(join(opts.dataDir, "projects", projectId, "memory")),
    model: opts.model,
    agy: opts.agy,
    claude: opts.claude,
    stallMs: opts.stallMs,
    timers: opts.timers,
    settings: opts.ephemeral ? undefined : new FileSettings(join(opts.dataDir, "settings.json")),
  });
  const host = new LocalHost(opts.dataDir);
  orch.setSystemLanguage(systemLocale(process.env.YOUHANESS_SYSTEM_LOCALE ?? Intl.DateTimeFormat().resolvedOptions().locale));
  if (codex) await orch.connectRunner(LOCAL_RUNNER, { codex, host, fresh: true, name: translate("local.this_pc"), appVersion: process.env.YOUHANESS_APP_VERSION });
  return { orch, host };
}
