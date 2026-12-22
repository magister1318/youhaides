import { t as translate } from "./i18n.ts";
import { systemLocale } from "./preferences.ts";
import { existsSync, writeFileSync } from "node:fs";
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
  const store = new Store(opts.ephemeral ? null : openBackend(opts.dataDir));
  if (!opts.ephemeral) keepRoutinesBackup(store, opts.dataDir);
  let damaged: string | undefined;
  const orch = new Orchestrator({
    store,
    thumbnailFiles: new DiskFiles(join(opts.dataDir, "thumbnails")),
    memory: (projectId) => new ProjectMemory(join(opts.dataDir, "projects", projectId, "memory")),
    model: opts.model,
    agy: opts.agy,
    claude: opts.claude,
    stallMs: opts.stallMs,
    timers: opts.timers,
    settings: opts.ephemeral ? undefined : new FileSettings(join(opts.dataDir, "settings.json"), (kept) => { damaged = kept; }),
  });
  const host = new LocalHost(opts.dataDir);
  orch.setSystemLanguage(systemLocale(process.env.YOUHANESS_SYSTEM_LOCALE ?? Intl.DateTimeFormat().resolvedOptions().locale));
  // After the language is known: the notice is text the person reads.
  if (damaged) orch.startupNotices.push(translate("core.settings_damaged", { file: damaged }));
  if (codex) await orch.connectRunner(LOCAL_RUNNER, { codex, host, fresh: true, name: translate("local.this_pc"), appVersion: process.env.YOUHANESS_APP_VERSION });
  return { orch, host };
}

/**
 * Before 1.5.0 changes stored routines for the first time (revisions, run records), their 1.4.0
 * form is copied once to routines.json.bak in the data folder, to go back to by hand.
 */
export function keepRoutinesBackup(store: Store, dataDir: string): boolean {
  const file = join(dataDir, "routines.json.bak");
  const old = store.projects.filter((p) => p.routines?.some((r) => r.revision === undefined));
  if (!old.length || existsSync(file)) return false;
  const routines = Object.fromEntries(store.projects.filter((p) => p.routines?.length).map((p) => [p.id, p.routines]));
  writeFileSync(file, JSON.stringify({ format: "youhaness-routines", version: 1, savedAt: new Date().toISOString(), routines }, null, 2) + "\n", { flag: "wx" });
  return true;
}
