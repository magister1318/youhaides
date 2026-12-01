import { useEffect, useMemo, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { FolderX, RefreshCw, Search, Trash2 } from "lucide-react";
import type { LibraryItem, Project, Thread } from "../../../packages/core/src/types.ts";
import { FileCard } from "./Outputs.tsx";
import { libraryFileView } from "./fileViews.ts";
import { formatBytes } from "./fileCache.ts";
import type { YouhanessState, PageCommand } from "./useYouhaness.ts";
import { Ago } from "./ui.tsx";

const KINDS: Array<{ id: LibraryItem["kind"] | "all"; label: string }> = [
  { id: "all", label: "전체" },
  { id: "output", label: "결과물" },
  { id: "attachment", label: "첨부" },
  { id: "shared", label: "공용 폴더" },
];

/** Every file of the project in one place: what threads made, what the person attached, the shared folder. */
export function LibraryDialog({ open, onOpenChange, state, project, send }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  state: YouhanessState;
  project: Project;
  send: (cmd: PageCommand) => void;
}) {
  const [kind, setKind] = useState<LibraryItem["kind"] | "all">("all");
  const [thread, setThread] = useState("");
  const [q, setQ] = useState("");
  const load = () => send({ type: "loadLibrary", projectId: project.id });
  const removeShared = (path: string | null) => {
    const what = path === null ? "공용 폴더의 모든 파일을" : `공용 폴더의 ${path}을(를) (폴더면 안의 파일까지)`;
    if (!window.confirm(`${what} 지울까요? 이 PC에서 삭제되며 되돌릴 수 없습니다.`)) return;
    send({ type: "deleteShared", projectId: project.id, path });
  };
  useEffect(() => {
    if (open) load();
  }, [open, project.id]);
  const items = state.libraries[project.id];
  const threads = useMemo(() => new Map(state.threads.filter((t) => t.projectId === project.id).map((t) => [t.id, t])), [state.threads, project.id]);
  const shown = (items ?? []).filter(
    (i) => (kind === "all" || i.kind === kind) && (!thread || i.threadId === thread) && (!q || `${i.where ?? ""}/${i.name}`.toLowerCase().includes(q.toLowerCase())),
  );
  const views = shown.map(libraryFileView);
  const withList = views.map((v) => ({ ...v, siblings: views }));
  const usedThreads = [...new Set((items ?? []).map((i) => i.threadId).filter(Boolean) as string[])].map((id) => threads.get(id)).filter(Boolean) as Thread[];
  return (
    // Not modal: a file opens in the viewer above the library, and closing it comes back here.
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Dialog.Portal>
        <div className="overlay library-overlay" onClick={() => onOpenChange(false)} />
        <Dialog.Content title="라이브러리" className="dialog library" aria-describedby={undefined} onInteractOutside={(e) => e.preventDefault()} headerActions={
          <>
            <span className="muted small">{items ? `${items.length}개` : "불러오는 중…"}</span>
            <button className="icon-btn" onClick={load} aria-label="새로 고침"><RefreshCw size={15} /></button>
          </>
        }>
          <div className="library-filters">
            <div className="seg">
              {KINDS.map((k) => (
                <button key={k.id} className={kind === k.id ? "on" : ""} onClick={() => setKind(k.id)}>{k.label}</button>
              ))}
            </div>
            <select value={thread} onChange={(e) => setThread(e.target.value)}>
              <option value="">모든 스레드</option>
              {usedThreads.map((t) => <option key={t.id} value={t.id}>{t.kind === "coordinator" ? "프로젝트 채팅" : t.title}</option>)}
            </select>
            {kind === "shared" && (items ?? []).some((i) => i.kind === "shared") && (
              <button className="btn ghost sm danger" onClick={() => removeShared(null)}><Trash2 size={14} /> 공용 폴더 비우기</button>
            )}
            <label className="library-search">
              <Search size={14} />
              <input value={q} placeholder="파일 이름 찾기" onChange={(e) => setQ(e.target.value)} />
            </label>
          </div>
          <div className="library-list">
            {items && shown.length === 0 && <div className="muted small pad">{items.length ? "맞는 파일이 없습니다." : "아직 파일이 없습니다. 스레드가 만든 파일, 첨부한 파일, 공용 폴더의 파일이 여기에 모입니다."}</div>}
            {shown.map((i, n) => (
              <div key={`${i.kind}:${i.url}`} className="library-item">
                <FileCard file={withList[n]!} />
                <div className="library-meta muted small">
                  <span>{i.kind === "shared" ? "공용 폴더" : i.threadId ? (threads.get(i.threadId)?.kind === "coordinator" ? "프로젝트 채팅" : (threads.get(i.threadId)?.title ?? "지운 스레드")) : ""}</span>
                  {i.size !== undefined && <span>{formatBytes(i.size)}</span>}
                  <Ago ts={i.ts} />
                  {i.kind === "shared" && (
                    <button className="icon-btn" title="공용 폴더에서 지우기" aria-label="공용 폴더에서 지우기" onClick={() => removeShared([i.where, i.name].filter(Boolean).join("/"))}>
                      <Trash2 size={13} />
                    </button>
                  )}
                  {i.kind === "shared" && i.where && (
                    <button className="icon-btn" title={`${i.where} 폴더째 지우기`} aria-label={`${i.where} 폴더째 지우기`} onClick={() => removeShared(i.where!)}>
                      <FolderX size={13} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
