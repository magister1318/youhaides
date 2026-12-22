import type { Engine, ModelChoice, ModelOption, Project, ThreadKind } from "./types.ts";

/**
 * What differs between the engines, in one place. The page reads this table too, so it holds
 * plain data only. A new engine or a changed ability is a change here, not a search for names.
 */
export interface EngineSpec {
  name: string;
  /** Runs its own CLI on this PC (acp/local.ts) instead of Codex's app-server. */
  local: boolean;
  /** Models Youhaness offers. Empty: Codex lists its own, and Antigravity uses its CLI's setting. */
  models: ModelOption[];
  /** Used when neither the thread nor the project picks. */
  defaults: Record<ThreadKind, ModelChoice>;
}

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const claude = (id: string, displayName: string, isDefault = false): ModelOption =>
  ({ id, displayName, description: "", efforts: CLAUDE_EFFORTS, defaultEffort: null, isDefault });
const unset: ModelChoice = { model: null, effort: null };

export const ENGINES: Record<Engine, EngineSpec> = {
  codex: {
    name: "Codex", local: false, models: [],
    // The coordinator only routes work; the PC's default (often xhigh) made it take ten seconds and more.
    defaults: { coordinator: { model: null, effort: "low" }, worker: unset },
  },
  agy: { name: "Antigravity CLI", local: true, models: [], defaults: { coordinator: unset, worker: unset } },
  claude: {
    name: "Claude Code", local: true,
    // "sonnet" is Claude Code's name for the latest Sonnet it knows; it also stands in when another model cannot be used.
    models: [claude("sonnet", "Sonnet", true), claude("claude-opus-5-6", "Opus 5.6"), claude("claude-fable-5-2", "Fable 5.2"), claude("claude-haiku-5-5", "Haiku 5.5")],
    defaults: { coordinator: { model: "sonnet", effort: "low" }, worker: { model: "sonnet", effort: "high" } },
  },
};
export const ENGINE_IDS = Object.keys(ENGINES) as Engine[];

export const engineOf = (project?: Pick<Project, "engine"> | null): Engine => project?.engine ?? "codex";
export const isLocalEngine = (engine: Engine): engine is Exclude<Engine, "codex"> => ENGINES[engine].local;

/**
 * A model name as a person or the coordinator writes it ("Opus 5.6", "opus", "claude-opus-5-6")
 * as the name Claude Code takes; undefined when it is not a Claude model.
 */
export function claudeModel(name: string | null | undefined): string | undefined {
  const n = (name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^claude-|-$/g, "");
  if (!n) return undefined;
  const short = (id: string) => id.replace(/^claude-/, "");
  const known = ENGINES.claude.models.find((m) => short(m.id) === n || short(m.id).startsWith(`${n}-`));
  return known?.id ?? (/^(fable|opus|sonnet|haiku)(-\d+)+$/.test(n) ? `claude-${n}` : undefined);
}

/** What Claude Code runs with: the first usable choice, else the table's. Model and effort are picked separately. */
export function claudeChoice(kind: ThreadKind, ...choices: Array<Partial<ModelChoice> | undefined>): { model: string; effort: string } {
  const base = ENGINES.claude.defaults[kind];
  return {
    model: choices.map((c) => claudeModel(c?.model)).find(Boolean) ?? base.model!,
    effort: choices.map((c) => c?.effort).find((e) => !!e && CLAUDE_EFFORTS.includes(e)) ?? base.effort!,
  };
}

export const modelName = (id: string): string =>
  ENGINES.claude.models.find((m) => m.id === id)?.displayName ?? id.replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, " $1.$2").replace(/^./, (c) => c.toUpperCase());
