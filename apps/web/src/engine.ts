import { engineOf } from "../../../packages/core/src/engines.ts";
import type { ModelChoice, ModelOption, Project, RunnerInfo, ThreadKind } from "../../../packages/core/src/types.ts";
import { t as translate, type MessageKey } from "./i18n/index.ts";

const ABOUT: Record<string, MessageKey> = {
  sonnet: "engine.model.sonnet",
  "claude-opus-5-6": "engine.model.opus",
  "claude-fable-5-2": "engine.model.fable",
  "claude-haiku-5-5": "engine.model.haiku",
};

/** The models a project's threads can pick from on this PC; none when its engine or an older app cannot switch. */
export function modelsFor(project: Project | null | undefined, runner: RunnerInfo | null | undefined): ModelOption[] {
  const engine = engineOf(project);
  if (engine === "codex") return runner?.models ?? [];
  if (engine === "claude") return (runner?.claude?.models ?? []).map((m) => ({ ...m, description: ABOUT[m.id] ? translate(ABOUT[m.id]!) : m.description }));
  return [];
}

/** What a thread runs with when neither it nor the project picks. */
export function engineDefaults(project: Project, runner: RunnerInfo | null | undefined, kind: ThreadKind): ModelChoice | undefined {
  return engineOf(project) === "claude" ? runner?.claude?.defaults[kind] : runner?.codexDefaults;
}
