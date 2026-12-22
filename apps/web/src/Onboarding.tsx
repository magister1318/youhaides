import { ENGINES } from "../../../packages/core/src/engines.ts";
import type { Engine } from "../../../packages/core/src/types.ts";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, FolderOpen, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { CodexStatus, UiCommand } from "../../../packages/core/src/types.ts";
import { compareVersions } from "../../../packages/core/src/versions.ts";
import * as Dialog from "./Dialog.tsx";
import { LanguagePicker } from "./i18n/LanguagePicker.tsx";
import { t } from "./i18n/index.ts";
import { RunnerAccount } from "./Runners.tsx";
import { EnginePicker, ProjectNameField } from "./NewProject.tsx";
import type { YouhanessState } from "./useYouhaness.ts";

function codexLabel(status: CodexStatus | undefined): string {
  const version = status?.version ?? "";
  switch (status?.state) {
    case "installing": return t("onboarding.codex_installing", { version });
    case "ready": return status.latest && status.version && compareVersions(status.latest, status.version) > 0
      ? t("onboarding.codex_update", { version, latest: status.latest })
      : t("onboarding.codex_ready", { version });
    case "failed": return t("onboarding.codex_failed");
    default: return t("onboarding.codex_starting");
  }
}

export function Onboarding({ state, send, finish, openProject, restore }: {
  state: YouhanessState;
  send: (cmd: UiCommand) => void;
  finish: () => void;
  openProject: (threadId: string) => void;
  restore?: () => void;
}) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const runner = state.runners[0] ?? null;
  useEffect(() => { heading.current?.focus(); }, [step]);
  useEffect(() => {
    if (!picking || state.picked?.runnerId !== runner?.id) return;
    if (state.picked?.path) setFolder(state.picked.path);
    setPicking(false);
  }, [state.picked]);
  useEffect(() => {
    if (!state.error) return;
    setCreating(null);
    setPicking(false);
  }, [state.error]);
  useEffect(() => {
    if (!creating || state.createdProject?.requestId !== creating) return;
    openProject(state.createdProject.project.coordinatorThreadId);
    finish();
  }, [state.createdProject, creating]);

  const [engine, setEngine] = useState<Engine>("codex");
  const headingText = step === 1 ? t("onboarding.welcome") : step === 2 ? t("engine.label") : t("onboarding.first_project");
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) finish(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={t("onboarding.guide")} className="dialog onboarding" aria-describedby={undefined} onPointerDownOutside={(e) => e.preventDefault()} onOpenAutoFocus={(e) => { e.preventDefault(); heading.current?.focus(); }}>
          <div className="onboarding-content">
            <div className="onboarding-progress" aria-label={t("onboarding.step", { step })}>
              {[1, 2, 3].map((n) => <span key={n} className={n <= step ? "on" : ""} />)}
            </div>
            {step === 1 && <img className="onboarding-logo" src="/logo.svg" alt="" />}
            <h2 ref={heading} tabIndex={-1}>{headingText}</h2>
            {step === 1 && <>
              <p>{t("onboarding.intro")}<br />{t("onboarding.threads")}</p>
              <p className="onboarding-note"><ShieldCheck size={17} aria-hidden /> <span>{t("onboarding.privacy")}</span></p>
              <LanguagePicker value={state.preferences?.language ?? "system"} send={send} />
            </>}
            {step === 2 && <>
              <EnginePicker value={engine} onChange={setEngine} />
              {engine === "codex" && <>
              <p>{t("onboarding.codex_description")}</p>
              <div className="onboarding-checks">
                <div className="onboarding-check" role="status">
                  <CheckIcon state={state.codexStatus?.state === "ready" ? "ok" : state.codexStatus?.state === "failed" ? "bad" : "wait"} />
                  <div className="onboarding-check-body"><b>Codex</b><span className="muted small">{codexLabel(state.codexStatus)}</span></div>
                  <button type="button" className="btn ghost sm" onClick={() => send({ type: "checkCodex" })}><RefreshCw size={13} /> {t("onboarding.check")}</button>
                </div>
                <div className="onboarding-check">
                  <CheckIcon state={runner?.account.loggedIn ? "ok" : runner?.account.pendingLogin ? "wait" : "bad"} />
                  <div className="onboarding-check-body"><b>ChatGPT</b><RunnerAccount runner={runner} send={send} compact /></div>
                </div>
              </div>
              </>}
            </>}
            {step === 3 && <>
              <p>{t("onboarding.project_description")} · {ENGINES[engine].name}</p>
              <form id="onboarding-project" onSubmit={(event) => {
                event.preventDefault();
                if (!name.trim() || creating) return;
                const requestId = crypto.randomUUID();
                setCreating(requestId);
                send({ type: "createProject", engine, requestId, name: name.trim(), repoPath: folder.trim() || undefined, runnerId: runner?.id });
              }}>
                <ProjectNameField name={name} onChange={setName} />
                <div className="field">
                  <label htmlFor="onboarding-folder">{t("onboarding.project_folder")}</label>
                  <div className="path-row">
                    <input id="onboarding-folder" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={t("newProject.example_c_users_me_projects_blog")} spellCheck={false} />
                    <button className="btn" type="button" disabled={!runner?.online || picking} onClick={() => {
                      if (!runner) return;
                      setPicking(true);
                      send({ type: "pickFolder", runnerId: runner.id });
                    }}><FolderOpen size={15} /> {picking ? t("newProject.selecting") : t("newProject.browse")}</button>
                  </div>
                </div>
              </form>
              {restore && <button type="button" className="link" onClick={restore}>{t("backup.github_restore")}</button>}
            </>}
            {state.error && <p className="muted small" role="status">{state.error}</p>}
          </div>
          <div className="dialog-actions onboarding-actions">
            {step > 1 && <button className="btn ghost" onClick={() => setStep(step - 1)}><ChevronLeft size={16} /> {t("onboarding.back")}</button>}
            <button className="link" onClick={finish}>{t("onboarding.skip")}</button>
            {step < 3
              ? <button className="btn primary" onClick={() => setStep(step + 1)}>{t("onboarding.next")}</button>
              : <button className="btn primary" type="submit" form="onboarding-project" disabled={!name.trim() || !!creating || !state.connected}>{t(creating ? "onboarding.creating" : "onboarding.open_project")}</button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CheckIcon({ state }: { state: "ok" | "wait" | "bad" }) {
  if (state === "ok") return <CheckCircle2 className="check-icon ok" size={20} aria-hidden />;
  if (state === "wait") return <Loader2 className="check-icon wait" size={20} aria-hidden />;
  return <AlertCircle className="check-icon bad" size={20} aria-hidden />;
}
