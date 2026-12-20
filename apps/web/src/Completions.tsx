import { t as translate } from "./i18n/index.ts";
import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Project, Thread } from "../../../packages/core/src/types.ts";
import * as Dialog from "./Dialog.tsx";
import type { PageCommand } from "./useYouhaness.ts";
import { finishedWorker, unseenCompletion } from "./workspaceLogic.ts";
import { fullTime, timeLabel } from "./time.ts";

type Send = (cmd: PageCommand) => void;
type Receipt = { threadId: string; at: number };

const DAY = 24 * 60 * 60 * 1000;

/** Kept for callers: the app-wide time label. */
export const completedLabel = timeLabel;

/** "Mark all seen" with a five-second undo, for exactly the completions that were listed. */
export function useBulkSee(send: Send) {
  const [undo, setUndo] = useState<Receipt[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const seeAll = (threads: Thread[]) => {
    const items = threads.filter(unseenCompletion).map((t) => ({ threadId: t.id, at: t.completion!.at }));
    if (!items.length) return;
    send({ type: "seeCompletions", items, seen: true });
    clearTimeout(timer.current);
    setUndo(items);
    timer.current = setTimeout(() => setUndo(null), 5000);
  };
  const revert = () => {
    if (!undo) return;
    send({ type: "seeCompletions", items: undo, seen: false });
    clearTimeout(timer.current);
    setUndo(null);
  };
  return { seeAll, undo, revert };
}

export function UndoBar({ count, onUndo }: { count: number; onUndo: () => void }) {
  return (
    <div className="undo-bar" role="status">
      <span>{translate("completions.marked_seen")} {count}</span>
      <button type="button" onClick={onUndo}>{translate("completions.undo")}</button>
    </div>
  );
}

/** A project's finished threads: unseen ones first, the seen ones of the last week folded below. */
export function CompletionDialog({ project, threads, send, onSelect, onClose }: {
  project: Project; threads: Thread[]; send: Send; onSelect: (id: string) => void; onClose: () => void;
}) {
  const now = Date.now();
  const finished = threads.filter((t) => t.projectId === project.id && finishedWorker(t))
    .sort((a, b) => b.completion!.at - a.completion!.at);
  const unseen = finished.filter(unseenCompletion);
  const seen = finished.filter((t) => t.completion!.seen && now - t.completion!.at < 7 * DAY);
  const [showSeen, setShowSeen] = useState(false);
  const { seeAll, undo, revert } = useBulkSee(send);
  const row = (t: Thread, fresh: boolean) => (
    <button key={t.id} className={`completion-row${fresh ? "" : " seen"}`} onClick={() => { onClose(); onSelect(t.id); }}>
      {fresh && <span className="completion-dot" aria-label={translate("completions.unseen")} />}
      <span className="completion-title">{t.title}</span>
      <time className="completion-when" dateTime={new Date(t.completion!.at).toISOString()} title={fullTime(t.completion!.at)}>
        {completedLabel(t.completion!.at, now)}
      </time>
      <ChevronRight size={16} aria-hidden className="completion-chev" />
    </button>
  );
  return (
    <Dialog.Root open onOpenChange={(v) => { if (!v) onClose(); }}>
      <Dialog.Portal><Dialog.Overlay className="overlay" />
        <Dialog.Content className="dialog completion-dialog" aria-describedby={undefined}
          title={<>{project.name}{unseen.length > 0 && <span className="completion-title-count">{translate("completions.unseen")} {unseen.length}</span>}</>}
          headerActions={unseen.length > 0 && <button type="button" className="btn sm completion-all" onClick={() => seeAll(unseen)}>{translate("completions.mark_all_seen")}</button>}>
          {unseen.length > 0
            ? <section aria-label={translate("completions.unseen")}>{unseen.map((t) => row(t, true))}</section>
            : <p className="completion-empty muted">{translate("completions.no_new_results")}</p>}
          {seen.length > 0 && <section className="completion-seen">
            <button type="button" className="completion-section" aria-expanded={showSeen} onClick={() => setShowSeen(!showSeen)}>
              <ChevronRight size={14} aria-hidden /> {translate("completions.seen_in_7_days")} {seen.length}
            </button>
            {showSeen && seen.map((t) => row(t, false))}
          </section>}
          {undo && <UndoBar count={undo.length} onUndo={revert} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
