import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { ArrowUp, Cloud, Folder, FolderOpen, GitBranch, HardDrive, List, Monitor } from "lucide-react";
import type { FolderListing, Project, RunnerInfo, UiCommand } from "../../../packages/core/src/types.ts";
import type { AdeState } from "./useAde.ts";

type Send = (cmd: UiCommand) => void;

/** The last part of a folder path or repository URL, for naming the project after it. */
export function nameFrom(source: string): string {
  return source.trim().replace(/[\\/]+$/, "").split(/[\\/:]/).filter(Boolean).pop()?.replace(/\.git$/, "") ?? "";
}

export function NewProjectDialog({ open, onOpenChange, state, defaultRunner, send }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  state: AdeState;
  defaultRunner: string | undefined;
  send: Send;
}) {
  const hub = !!state.hub;
  const runners = state.runners;
  const [where, setWhere] = useState<"cloud" | "folder">("cloud");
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
    setName("");
    setRepoUrl("");
    setPath("");
    setBrowsing(false);
    setPicking(false);
  };
  const source = where === "folder" ? path : repoUrl;
  const ready = where === "cloud" || (!!path.trim() && !!pc);
  const recent = [...new Set(state.projects.filter((p) => p.repoPath && (p.runnerId ?? "local") === pc?.id).map((p) => p.repoPath!))].slice(0, 5);

  return (
    <Dialog.Root open={open} onOpenChange={(v) => (onOpenChange(v), v || reset())}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title="새 프로젝트" className="dialog wide" aria-describedby={undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!ready) return;
              const projectName = name.trim() || nameFrom(source) || "새 프로젝트";
              if (where === "folder") send({ type: "createProject", name: projectName, repoPath: path.trim(), runnerId: pc?.id });
              else send({ type: "createProject", name: projectName, ...(repoUrl.trim() ? { repoUrl: repoUrl.trim() } : {}) });
              onOpenChange(false);
              reset();
            }}
          >
            <label>
              이름
              <input placeholder={nameFrom(source) || "예: 블로그 자동화"} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>

            <div className="field">
              <div className="field-label">어디서 작업하나요?</div>
              <div className="choice-row" role="radiogroup">
                <button type="button" role="radio" aria-checked={where === "cloud"} className={`choice ${where === "cloud" ? "on" : ""}`} onClick={() => setWhere("cloud")}>
                  <Cloud size={18} />
                  <span>
                    <b>{hub ? "클라우드" : "폴더 없이"}</b>
                    <span className="muted small">{hub ? "어느 PC에서나 이어서 합니다. 켜져 있는 PC가 일을 맡고, 결과 파일은 허브에 보관됩니다." : "스레드마다 ADE가 작업 폴더를 만듭니다."}</span>
                  </span>
                </button>
                <button type="button" role="radio" aria-checked={where === "folder"} className={`choice ${where === "folder" ? "on" : ""}`} onClick={() => setWhere("folder")}>
                  <Monitor size={18} />
                  <span>
                    <b>{hub ? "PC 폴더" : "이 PC의 폴더"}</b>
                    <span className="muted small">{hub ? "한 PC의 폴더에서 작업합니다. 그 PC가 켜져 있을 때만 일합니다." : "이미 있는 폴더나 git 저장소에서 작업합니다."}</span>
                  </span>
                </button>
              </div>
            </div>

            {where === "cloud" && (
              <label>
                <span>Git 저장소 <span className="muted">(선택)</span></span>
                <input placeholder="https://github.com/me/repo" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} spellCheck={false} />
                <span className="muted small">코드 작업이면 넣으세요. 일을 맡은 PC가 저장소를 받아 스레드마다 브랜치로 작업하고, 병합하면 원격에 올립니다.</span>
              </label>
            )}

            {where === "folder" && (
              <>
                {hub && runners.length > 0 && (
                  <label>
                    PC
                    <select value={pc?.id} onChange={(e) => (setRunnerId(e.target.value), setPath(""), setBrowsing(false))}>
                      {runners.map((r) => <option key={r.id} value={r.id}>{r.name}{r.online ? "" : " (꺼짐)"}</option>)}
                    </select>
                  </label>
                )}
                <div className="field">
                  <div className="field-label">폴더</div>
                  <div className="path-row">
                    <input placeholder="예: C:\Users\me\projects\blog" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
                    <button
                      type="button"
                      className="btn"
                      disabled={!pc?.online || picking}
                      title={pc ? `${pc.name} 화면에 폴더 선택 창을 띄웁니다` : undefined}
                      onClick={() => {
                        if (!pc) return;
                        setPicking(true);
                        send({ type: "pickFolder", runnerId: pc.id });
                      }}
                    >
                      <FolderOpen size={15} /> {picking ? "고르는 중…" : "찾아보기"}
                    </button>
                    <button type="button" className={`btn ${browsing ? "on" : ""}`} disabled={!pc?.online} title="이 창에서 폴더 목록으로 고르기" onClick={() => setBrowsing(!browsing)}>
                      <List size={15} /> 목록
                    </button>
                  </div>
                  {picking && <span className="muted small">{pc?.name} 화면에 폴더 선택 창이 열렸습니다. 거기서 폴더를 고르세요.</span>}
                  {!picking && pc && !pc.online && <span className="muted small">{pc.name}이(가) 꺼져 있습니다. 폴더 프로젝트는 그 PC가 켜져 있어야 만들 수 있습니다.</span>}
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
                  <span className="muted small">git 저장소면 코드 스레드마다 따로 작업 트리를 만들어 서로 겹치지 않게 합니다.</span>
                </div>
              </>
            )}

            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="btn ghost">취소</button>
              </Dialog.Close>
              <button type="submit" className="btn primary" disabled={!ready || (where === "folder" && !pc?.online)}>만들기</button>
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
          <button type="button" className="icon-btn" disabled={!listing?.parent} onClick={() => listing?.parent && go(listing.parent)} title="위 폴더">
            <ArrowUp size={14} />
          </button>
          <code className="fb-path" title={here ?? ""}>{here ?? `${runner.name}에서 시작할 곳을 고르세요`}</code>
        </div>
        <div className="fb-list">
          {loading && <div className="muted small pad">불러오는 중…</div>}
          {!loading && here && listing!.folders.length === 0 && <div className="muted small pad">하위 폴더가 없습니다.</div>}
          {!loading &&
            listing?.folders.map((f) => (
              <button type="button" key={f.path} className="fb-item" onClick={() => go(f.path)} onDoubleClick={() => onChoose(f.path)} title={f.path}>
                <Folder size={14} /> <span className="fb-name">{f.name}</span>
                {f.git && <span className="fb-git"><GitBranch size={11} /> git</span>}
              </button>
            ))}
        </div>
        <div className="fb-foot">
          <span className="muted small">폴더를 눌러 들어가고, 두 번 누르면 바로 고릅니다.</span>
          <button type="button" className="btn primary sm" disabled={!here} onClick={() => here && onChoose(here)}>이 폴더 선택</button>
        </div>
      </div>
    </div>
  );
}

/** Where a project works, in a line for its settings. */
export function projectLocation(project: Project, runners: RunnerInfo[]): string {
  if (project.repoPath) return `${runners.find((r) => r.id === (project.runnerId ?? "local"))?.name ?? "PC"} · ${project.repoPath}`;
  return project.repoUrl ? `클라우드 · ${project.repoUrl}` : "클라우드 (폴더 없음)";
}
