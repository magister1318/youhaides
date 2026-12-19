import {tr} from "./labels.ts";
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

/** "모두 확인" with a five-second undo, for exactly the completions that were listed. */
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
      <span>{tr("확인한 완료","Marked seen","確認済み")} {count}</span>
      <button type="button" onClick={onUndo}>{tr("되돌리기","Undo","元に戻す")}</button>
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
      {fresh && <span className="completion-dot" aria-label={tr("미확인","Unseen","未確認")} />}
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
          title={<>{project.name}{unseen.length > 0 && <span className="completion-title-count">{tr("미확인","Unseen","未確認")} {unseen.length}</span>}</>}
          headerActions={unseen.length > 0 && <button type="button" className="btn sm completion-all" onClick={() => seeAll(unseen)}>{tr("모두 확인","Mark all seen","すべて確認")}</button>}>
          {unseen.length > 0
            ? <section aria-label={tr("미확인","Unseen","未確認")}>{unseen.map((t) => row(t, true))}</section>
            : <p className="completion-empty muted">{tr("새로 확인할 완료가 없습니다.","No new results.","新しい結果はありません。")}</p>}
          {seen.length > 0 && <section className="completion-seen">
            <button type="button" className="completion-section" aria-expanded={showSeen} onClick={() => setShowSeen(!showSeen)}>
              <ChevronRight size={14} aria-hidden /> {tr("최근 7일 확인함","Seen in 7 days","7日以内の確認済み")} {seen.length}
            </button>
            {showSeen && seen.map((t) => row(t, false))}
          </section>}
          {undo && <UndoBar count={undo.length} onUndo={revert} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
