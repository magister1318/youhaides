import { t as translate } from "./i18n/index.ts";
import { useEffect, useMemo, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import { libraryRows, matchesQuery } from "./workspaceLogic.ts";
import { Pin, FolderX, RefreshCw, Search, Trash2 } from "lucide-react";
import type { LibraryItem, Project, Thread } from "../../../packages/core/src/types.ts";
import { FileCard } from "./Outputs.tsx";
import { libraryFileView } from "./fileViews.ts";
import { formatBytes } from "./fileCache.ts";
import type { YouhanessState, PageCommand } from "./useYouhaness.ts";
import { Ago } from "./ui.tsx";

const KINDS: Array<{ id: LibraryItem["kind"] | "all"; label: string }> = [
  { id: "all", get label() { return translate("library.all"); } },
  { id: "output", get label() { return translate("library.outputs"); } },
  { id: "attachment", get label() { return translate("library.attachments"); } },
  { id: "shared", get label() { return translate("library.shared_folder"); } },
];

/** Every file of the project in one place: what threads made, what the person attached, the shared folder. */
export function LibraryDialog({ open, onOpenChange, state, project, send }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  state: YouhanessState;
  project: Project;
  send: (cmd: PageCommand) => void;
}) {
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const pins = project.filePins ?? [];
  const [kind, setKind] = useState<LibraryItem["kind"] | "all">("all");
  const [thread, setThread] = useState("");
  const [q, setQ] = useState("");
  const load = () => send({ type: "loadLibrary", projectId: project.id });
  const removeShared = (path: string | null) => {
    const what = path === null ? translate("library.all_files_in_the_shared_folder") : translate("library.in_the_shared_folder_including_its_contents", { path });
    if (!window.confirm(translate("library.delete_the_deletion_from_this_pc_is", { what }))) return;
    send({ type: "deleteShared", projectId: project.id, path });
  };
  useEffect(() => {
    if (open) load();
  }, [open, project.id]);
  const items = state.libraries[project.id];
  const threads = useMemo(() => new Map(state.threads.filter((t) => t.projectId === project.id).map((t) => [t.id, t])), [state.threads, project.id]);
  const shown = libraryRows((items ?? []).filter(
    (i) => (kind === "all" || i.kind === kind) && (!thread || i.threadId === thread) && matchesQuery(q, [i.where, i.name].filter(Boolean).join("/"), i.threadId ? threads.get(i.threadId)?.title : undefined),
  ), pins, pinnedOnly);
  const views = shown.map(libraryFileView);
  const withList = views.map((v) => ({ ...v, siblings: views }));
  const usedThreads = [...new Set((items ?? []).map((i) => i.threadId).filter(Boolean) as string[])].map((id) => threads.get(id)).filter(Boolean) as Thread[];
  return (
    // Not modal: a file opens in the viewer above the library, and closing it comes back here.
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Dialog.Portal>
        <div className="overlay library-overlay" onClick={() => onOpenChange(false)} />
        <Dialog.Content title={translate("library.library")} className="dialog library" aria-describedby={undefined} onInteractOutside={(e) => e.preventDefault()} headerActions={
          <>
            <span className="muted small">{items ? translate("library.items", { length: items.length }) : translate("library.loading")}</span>
            <button className="icon-btn" onClick={load} aria-label={translate("library.refresh")}><RefreshCw size={15} /></button>
          </>
        }>
          <div className="library-filters">
            <div className="seg">
              {KINDS.map((k) => (
                <button key={k.id} className={kind === k.id ? "on" : ""} onClick={() => setKind(k.id)}>{k.label}</button>
              ))}
            </div>
            <button className="btn sm" aria-pressed={pinnedOnly} onClick={() => setPinnedOnly(!pinnedOnly)}>
              <Pin size={14} fill={pinnedOnly ? "currentColor" : "none"} /> {translate("library.pinnedOnly")}
            </button>
            <select aria-label={translate("library.all_threads")} value={thread} onChange={(e) => setThread(e.target.value)}>
              <option value="">{translate("library.all_threads")}</option>
              {usedThreads.map((t) => <option key={t.id} value={t.id}>{t.kind === "coordinator" ? translate("commandPalette.project_chat") : t.title}</option>)}
            </select>
            {kind === "shared" && (items ?? []).some((i) => i.kind === "shared") && (
              <button className="btn ghost sm danger" onClick={() => removeShared(null)}><Trash2 size={14} />{translate("library.empty_shared_folder")}</button>
            )}
            <label className="library-search">
              <Search size={14} />
              <input aria-label={translate("library.search_file_names")} value={q} placeholder={translate("library.search_file_names")} onChange={(e) => setQ(e.target.value)} />
            </label>
          </div>
          <div className="library-list">
            {items && shown.length === 0 && <div className="muted small pad">{items.length ? translate("library.no_matching_files") : translate("library.files_created_by_threads_attachments_and_shared")}</div>}
            {shown.map((i, n) => (
              <div key={`${i.kind}:${i.url}`} className="library-item">
                <button className="icon-btn" aria-pressed={pins.includes(i.url)}
                  aria-label={i.name + " · " + translate(pins.includes(i.url) ? "threadContext.unpin" : "threadContext.pin")}
                  onClick={() => send({ type: "updateProject", projectId: project.id, filePin: { key: i.url, pinned: !pins.includes(i.url) } })}>
                  <Pin size={16} fill={pins.includes(i.url) ? "currentColor" : "none"} />
                </button>
                <FileCard file={withList[n]!} />
                <div className="library-meta muted small">
                  <span>{i.kind === "shared" ? translate("library.shared_folder") : i.threadId ? (threads.get(i.threadId)?.kind === "coordinator" ? translate("commandPalette.project_chat") : (threads.get(i.threadId)?.title ?? translate("library.deleted_thread"))) : ""}</span>
                  {i.size !== undefined && <span>{formatBytes(i.size)}</span>}
                  <Ago ts={i.ts} />
                  {i.kind === "shared" && (
                    <button className="icon-btn" title={translate("library.delete_from_shared_folder")} aria-label={translate("library.delete_from_shared_folder")} onClick={() => removeShared([i.where, i.name].filter(Boolean).join("/"))}>
                      <Trash2 size={13} />
                    </button>
                  )}
                  {i.kind === "shared" && i.where && (
                    <button className="icon-btn" title={translate("library.delete_entire_folder", { where: i.where })} aria-label={translate("library.delete_entire_folder", { where: i.where })} onClick={() => removeShared(i.where!)}>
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
