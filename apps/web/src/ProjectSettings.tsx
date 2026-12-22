import { ENGINES, engineOf, isLocalEngine } from "../../../packages/core/src/engines.ts";
import { t as translate, effortLabel } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import type { ModelChoice, ModelOption, Project } from "../../../packages/core/src/types.ts";
import * as Dialog from "./Dialog.tsx";
import { openSchedules } from "./scheduleNav.ts";
import { type PageCommand } from "./useYouhaness.ts";

type Send = (cmd: PageCommand) => void;

function ModelSelect({ label, unset, models, value, onChange }: { unset: string; label: string; models: ModelOption[]; value: ModelChoice | undefined; onChange: (v: ModelChoice) => void }) {
  const model = models.find((m) => m.id === value?.model) ?? null;
  const efforts = model?.efforts ?? [...new Set(models.flatMap((m) => m.efforts))];
  return (
    <div className="field-row">
      <span>{label}</span>
      <select value={value?.model ?? ""} onChange={(e) => onChange({ model: e.target.value || null, effort: value?.effort ?? null })}>
        <option value="">{unset}</option>
        {models.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}
      </select>
      <select value={value?.effort ?? ""} onChange={(e) => onChange({ model: value?.model ?? null, effort: e.target.value || null })}>
        <option value="">{translate("projectSettings.default_effort")}</option>
        {efforts.map((e) => <option key={e} value={e}>{effortLabel(e)}</option>)}
      </select>
    </div>
  );
}

export function ProjectSettingsDialog({ open, onOpenChange, project, location, models, mcp, send }: {
  mcp: string[] | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  project: Project;
  location: string;
  models: ModelOption[];
  send: Send;
}) {
  const engine = engineOf(project), local = isLocalEngine(engine);
  const unset = translate(local ? "composer.app_default" : "projectSettings.follow_codex_settings");
  const [name, setName] = useState(project.name);
  const [instructions, setInstructions] = useState(project.instructions);
  const [defaults, setDefaults] = useState(project.defaults ?? {});
  const [allow, setAllow] = useState(project.allow ?? []);
  const [mcpOff, setMcpOff] = useState(project.mcpOff ?? []);
  useEffect(() => {
    if (!open) return;
    if (!local && !mcp) send({ type: "loadMcp" });
    setMcpOff(project.mcpOff ?? []);
    setName(project.name);
    setInstructions(project.instructions);
    setDefaults(project.defaults ?? {});
    setAllow(project.allow ?? []);
  // Only on opening: a project event (a routine ran) must not reset what the person is editing.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={translate("appHeader.project_settings")} className="dialog wide" aria-describedby={undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send({ type: "updateProject", projectId: project.id, name, instructions, defaults, allow, mcpOff });
              onOpenChange(false);
            }}
          >
            <label>{translate("mcp.name")}{" "}<input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>{translate("projectSettings.project_instructions")}{" "}<textarea rows={5} value={instructions} placeholder={translate("projectSettings.rules_for_all_threads_and_the_coordinator")} onChange={(e) => setInstructions(e.target.value)} />
              <span className="muted small">{translate("projectSettings.applies_to_the_coordinator_and_all_threads")}</span>
            </label>
            {local && <div className="field"><b>{ENGINES[engine].name}</b><span className="muted small">{translate(engine === "claude" ? "engine.claude" : "engine.hint")}</span></div>}
            {(!local || models.length > 0) && (
            <div className="field">
              <div className="field-label">{translate("composer.default_model")}</div>
              <ModelSelect unset={unset} label={translate("appDialogs.coordinator")} models={models} value={defaults.coordinator} onChange={(v) => setDefaults({ ...defaults, coordinator: v })} />
              <ModelSelect unset={unset} label={translate("projectSettings.new_thread")} models={models} value={defaults.thread} onChange={(v) => setDefaults({ ...defaults, thread: v })} />
              <span className="muted small">{translate("projectSettings.a_model_selected_in_a_thread_takes")}</span>
            </div>
            )}
            {!local && <>
            <div className="field">
              <div className="field-label">{translate("projectSettings.allow_without_asking")}</div>
              {allow.length === 0 ? (
                <span className="muted small">{translate("projectSettings.no_permissions_yet_choose_always_allow_in")}</span>
              ) : (
                <ul className="allow-list">
                  {allow.map((r) => (
                    <li key={r.key}>
                      <span>{r.label}</span>
                      <button type="button" className="link small" onClick={() => setAllow(allow.filter((x) => x.key !== r.key))}>{translate("conversation.remove")}</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="field">
              <div className="field-label">{translate("projectSettings.mcp_servers_used_by_this_project")}</div>
              {!mcp ? (
                <span className="muted small">{translate("library.loading")}</span>
              ) : mcp.length === 0 ? (
                <span className="muted small">{translate("projectSettings.no_mcp_servers_have_been_added_to")}</span>
              ) : (
                <div className="mcp-toggles">
                  {mcp.map((n) => (
                    <label key={n} className="check">
                      <input type="checkbox" checked={!mcpOff.includes(n)} onChange={(e) => setMcpOff(e.target.checked ? mcpOff.filter((x) => x !== n) : [...mcpOff, n])} />
                      {n}
                    </label>
                  ))}
                  <span className="muted small">{translate("projectSettings.applies_to_new_threads_pc_only_servers")}</span>
                </div>
              )}
            </div>
            </>}
            <div className="field">
              <div className="field-label">{translate("projectSettings.routines")}</div>
              <span className="muted small">{translate("schedule.settings_hint", { count: project.routines?.length ?? 0 })}</span>
              <button type="button" className="link small sched-open-link" onClick={() => openSchedules({ projectId: project.id })}>{translate("schedule.open")}</button>
            </div>
            <LocationField project={project} location={location} send={send} />
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="btn ghost">{translate("backup.cancel")}</button>
              </Dialog.Close>
              <button type="submit" className="btn primary">{translate("mcp.save")}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Where the project works: its repository (cloud) or its folder on its PC, which can be changed. */
function LocationField({ project, location, send }: { project: Project; location: string; send: Send }) {
  const cloud = !project.repoPath && !project.folderNeedsReconnect;
  const now = (cloud ? project.repoUrl : project.repoPath) ?? "";
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(now);
  useEffect(() => setValue(now), [now]);
  if (!editing) {
    return (
      <div className="muted small">{project.folderNeedsReconnect && <p className="warn-text">{translate("backup.folder_reconnect")}</p>}{translate("projectSettings.location")}{" "}<code>{location}</code> <button type="button" className="link small" onClick={() => setEditing(true)}>{translate("projectSettings.change")}</button>
      </div>
    );
  }
  return (
    <div className="field">
      <div className="field-label">{cloud ? translate("projectSettings.repository_url") : translate("projectSettings.folder_path")}</div>
      <input value={value} placeholder={cloud ? translate("projectSettings.https_github_com_leave_blank_for_no") : translate("projectSettings.path_to_the_folder_on_that_pc")} onChange={(e) => setValue(e.target.value)} />
      <span className="muted small">{translate("projectSettings.the_coordinator_restarts_at_the_new_location")}{cloud ? "" : translate("projectSettings.create_a_new_project_to_switch_between")}</span>
      <div className="row-actions">
        <button type="button" className="btn ghost sm" onClick={() => (setEditing(false), setValue(now))}>{translate("backup.cancel")}</button>
        <button type="button" className="btn sm" disabled={value.trim() === now || (!cloud && !value.trim())} onClick={() => (send({ type: "moveProject", projectId: project.id, ...(cloud ? { repoUrl: value } : { repoPath: value }) }), setEditing(false))}>{translate("projectSettings.change_location")}</button>
      </div>
    </div>
  );
}
