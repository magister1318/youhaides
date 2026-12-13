import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { ArrowUp, Folder, FolderOpen, GitBranch, HardDrive, List, Monitor } from "lucide-react";
import type { Engine, FolderListing, Project, RunnerInfo, UiCommand } from "../../../packages/core/src/types.ts";
import type { YouhanessState } from "./useYouhaness.ts";

type Send = (cmd: UiCommand) => void;

export function EnginePicker({ value, onChange }: { value: Engine; onChange: (value: Engine) => void }) {
  return (
    <div className="field">
      <label>{translate("engine.label")}
        <select value={value} onChange={e => onChange(e.target.value as Engine)}>
          <option value="codex">Codex</option>
          <option value="agy">Antigravity CLI</option>
          <option value="claude">Claude Code</option>
        </select>
      </label>
      {value === "claude" && <span className="muted small">{translate("engine.claude")}</span>}
      {value === "agy" && <span className="muted small">{translate("engine.hint")}</span>}
    </div>
  );
}

export function ProjectNameField({ name, onChange, placeholder, autoFocus }: {
  name: string; onChange: (value: string) => void; placeholder?: string; autoFocus?: boolean;
}) {
  return (
    <label>
      {translate("mcp.name")}
      <input placeholder={placeholder || translate("newProject.example_blog_automation")} value={name} onChange={(event) => onChange(event.target.value)} autoFocus={autoFocus} />
    </label>
  );
}

/** The last part of a folder path or repository URL, for naming the project after it. */
export function nameFrom(source: string): string {
  return source.trim().replace(/[\\/]+$/, "").split(/[\\/:]/).filter(Boolean).pop()?.replace(/\.git$/, "") ?? "";
}

export function NewProjectDialog({ open, onOpenChange, state, defaultRunner, send }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  state: YouhanessState;
  defaultRunner: string | undefined;
  send: Send;
}) {
  const [engine, setEngine] = useState<Engine>("codex");
  const runners = state.runners;
  const [where, setWhere] = useState<"automatic" | "folder">("automatic");
  const [name, setName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [path, setPath] = useState("");
  const [runnerId, setRunnerId] = useState<string | undefined>(undefined);
  const [browsing, setBrowsing] = useState(false);
  const [picking, setPicking] = useState(false);
  const pc = runners.find((r) => r.id === (runnerId ?? defaultRunner)) ?? runners.find((r) => r.online) ?? runners[0];

  // The PC's own folder dialog answered (or the request failed).
  useEffect(() => {
    if (!state.picked || state.picked.runnerId !== pc?.id) return;
    setPicking(false);
    if (state.picked.path) setPath(state.picked.path);
  }, [state.picked]);
  useEffect(() => setPicking(false), [state.error]);

  const reset = () => {
    setEngine("codex");
    setName("");
    setRepoUrl("");
    setPath("");
    setBrowsing(false);
    setPicking(false);
  };
  const source = where === "folder" ? path : repoUrl;
  const ready = where === "automatic" || (!!path.trim() && !!pc);
  const recent = [...new Set(state.projects.filter((p) => p.repoPath && (p.runnerId ?? "local") === pc?.id).map((p) => p.repoPath!))].slice(0, 5);

  return (
    <Dialog.Root open={open} onOpenChange={(v) => (onOpenChange(v), v || reset())}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={translate("newProject.new_project")} className="dialog wide" aria-describedby={undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!ready) return;
              const projectName = name.trim() || nameFrom(source) || translate("newProject.new_project");
              if (where === "folder") send({ type: "createProject", engine, name: projectName, repoPath: path.trim(), runnerId: pc?.id });
              else send({ type: "createProject", engine, name: projectName, ...(repoUrl.trim() ? { repoUrl: repoUrl.trim() } : {}) });
              onOpenChange(false);
              reset();
            }}
          >
            <ProjectNameField name={name} onChange={setName} placeholder={nameFrom(source)} autoFocus />
            <EnginePicker value={engine} onChange={setEngine} />

            <div className="field">
              <div className="field-label">{translate("newProject.where_will_you_work")}</div>
              <div className="choice-row" role="radiogroup">
                <button type="button" role="radio" aria-checked={where === "automatic"} className={`choice ${where === "automatic" ? "on" : ""}`} onClick={() => setWhere("automatic")}>
                  <Folder size={18} />
                  <span>
                    <b>{translate("newProject.without_a_folder")}</b>
                    <span className="muted small">{translate("newProject.youhaness_creates_a_working_folder_for_each")}</span>
                  </span>
                </button>
                <button type="button" role="radio" aria-checked={where === "folder"} className={`choice ${where === "folder" ? "on" : ""}`} onClick={() => setWhere("folder")}>
                  <Monitor size={18} />
                  <span>
                    <b>{translate("newProject.folder_on_this_pc")}</b>
                    <span className="muted small">{translate("newProject.work_in_an_existing_folder_or_git")}</span>
                  </span>
                </button>
              </div>
            </div>

            {where === "automatic" && (
              <label>
                <span>{translate("newProject.git_repository")}{" "}<span className="muted">{translate("mcp.optional")}</span></span>
                <input placeholder="https://github.com/me/repo" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} spellCheck={false} />
                <span className="muted small">{translate("newProject.for_coding_work_youhaness_clones_the_repository")}</span>
              </label>
            )}

            {where === "folder" && (
              <>
                {runners.length > 0 && (
                  <label>
                    PC
                    <select value={pc?.id} onChange={(e) => (setRunnerId(e.target.value), setPath(""), setBrowsing(false))}>
                      {runners.map((r) => <option key={r.id} value={r.id}>{r.name}{r.online ? "" : translate("newProject.offline")}</option>)}
                    </select>
                  </label>
                )}
                <div className="field">
                  <div className="field-label">{translate("newProject.folder")}</div>
                  <div className="path-row">
                    <input placeholder={translate("newProject.example_c_users_me_projects_blog")} value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
                    <button
                      type="button"
                      className="btn"
                      disabled={!pc?.online || picking}
                      title={pc ? translate("newProject.open_the_folder_picker_on", { name: pc.name }) : undefined}
                      onClick={() => {
                        if (!pc) return;
                        setPicking(true);
                        send({ type: "pickFolder", runnerId: pc.id });
                      }}
                    >
                      <FolderOpen size={15} /> {picking ? translate("newProject.selecting") : translate("newProject.browse")}
                    </button>
                    <button type="button" className={`btn ${browsing ? "on" : ""}`} disabled={!pc?.online} title={translate("newProject.choose_from_the_folder_list_in_this")} onClick={() => setBrowsing(!browsing)}>
                      <List size={15} />{translate("newProject.list")}{" "}</button>
                  </div>
                  {picking && <span className="muted small">{pc?.name}{translate("newProject.the_folder_picker_is_open_select_a")}</span>}
                  {!picking && pc && !pc.online && <span className="muted small">{pc.name}{translate("newProject.is_offline_to_create_a_folder_project")}</span>}
                  {recent.length > 0 && !path && (
                    <div className="chips">
                      {recent.map((r) => (
                        <button type="button" key={r} className="chip" title={r} onClick={() => setPath(r)}>
                          <Folder size={12} /> {nameFrom(r)}
                        </button>
                      ))}
                    </div>
                  )}
                  {browsing && pc && (
                    <FolderBrowser
                      runner={pc}
                      listing={state.folders[pc.id]}
                      selected={path}
                      send={send}
                      onChoose={(p) => {
                        setPath(p);
                        setBrowsing(false);
                      }}
                    />
                  )}
                  <span className="muted small">{translate("newProject.for_a_git_repository_each_coding_thread")}</span>
                </div>
              </>
            )}

            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="btn ghost">{translate("backup.cancel")}</button>
              </Dialog.Close>
              <button type="submit" className="btn primary" disabled={!ready || (where === "folder" && !pc?.online)}>{translate("newProject.create")}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A PC's folders, browsed from any device: starting places on the left, subfolders on the right. */
function FolderBrowser({ runner, listing, selected, send, onChoose }: {
  runner: RunnerInfo;
  listing: FolderListing | undefined;
  selected: string;
  send: Send;
  onChoose: (path: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const go = (path: string | null) => {
    setLoading(true);
    send({ type: "listFolders", runnerId: runner.id, path });
  };
  // Start where the typed folder is, else at the PC's starting places.
  useEffect(() => go(selected.trim() || null), [runner.id]);
  useEffect(() => setLoading(false), [listing]);
  const here = listing?.path ?? null;
  const places = listing?.places ?? [];
  return (
    <div className="folder-browser">
      <div className="fb-places">
        {places.map((p) => (
          <button type="button" key={p.path} className={`fb-place ${here === p.path ? "on" : ""}`} onClick={() => go(p.path)} title={p.path}>
            {/^[A-Z]:\\$/.test(p.path) || p.path === "/" ? <HardDrive size={14} /> : <Folder size={14} />} {p.name}
          </button>
        ))}
      </div>
      <div className="fb-main">
        <div className="fb-head">
          <button type="button" className="icon-btn" disabled={!listing?.parent} onClick={() => listing?.parent && go(listing.parent)} title={translate("newProject.parent_folder")}>
            <ArrowUp size={14} />
          </button>
          <code className="fb-path" title={here ?? ""}>{here ?? translate("newProject.choose_where_to_start_on", { name: runner.name })}</code>
        </div>
        <div className="fb-list">
          {loading && <div className="muted small pad">{translate("library.loading")}</div>}
          {!loading && here && listing!.folders.length === 0 && <div className="muted small pad">{translate("newProject.no_subfolders")}</div>}
          {!loading &&
            listing?.folders.map((f) => (
              <button type="button" key={f.path} className="fb-item" onClick={() => go(f.path)} onDoubleClick={() => onChoose(f.path)} title={f.path}>
                <Folder size={14} /> <span className="fb-name">{f.name}</span>
                {f.git && <span className="fb-git"><GitBranch size={11} /> git</span>}
              </button>
            ))}
        </div>
        <div className="fb-foot">
          <span className="muted small">{translate("newProject.click_to_browse_a_folder_or_double")}</span>
          <button type="button" className="btn primary sm" disabled={!here} onClick={() => here && onChoose(here)}>{translate("newProject.select_this_folder")}</button>
        </div>
      </div>
    </div>
  );
}

/** Where a project works, in a line for its settings. */
export function projectLocation(project: Project, runners: RunnerInfo[]): string {
  if (project.repoPath) return `${runners.find((r) => r.id === (project.runnerId ?? "local"))?.name ?? "PC"} · ${project.repoPath}`;
  return project.repoUrl ? translate("newProject.cloud", { repoUrl: project.repoUrl }) : translate("newProject.cloud_no_folder");
}
