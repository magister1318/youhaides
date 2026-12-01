import { useId, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Paperclip, Pencil, Trash2 } from "lucide-react";
import * as Dialog from "./Dialog.tsx";
import type { PendingInput, Thread } from "../../../packages/core/src/types.ts";
import type { PageCommand } from "./useYouhaness.ts";
import { queuedInputPreview } from "./workspaceLogic.ts";
import { useNarrow } from "./panes.ts";

export function QueuedInputs({ thread, online, send }: { thread: Thread; online: boolean; send: (cmd: PageCommand) => void }) {
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const narrow = useNarrow();
  const listId = useId();
  const list = thread.pendingInputs ?? [];
  const change = (p: PendingInput, action: "delete" | "up" | "down") => send({ type: "updatePendingInput", threadId: thread.id, inputId: p.id!, action });
  if (!list.length && !edit) return null;
  return <div className={`queued-inputs ${expanded ? "expanded" : ""}`}><button className="queued-summary muted small" aria-expanded={!narrow || expanded} aria-controls={listId} onClick={() => setExpanded((v) => !v)}>대기 중 {list.length}건 · {online ? "작업이 끝나면 보냅니다" : "PC가 켜지면 보냅니다"}<ChevronDown size={14} /></button><div id={listId} className="queued-list" hidden={narrow && !expanded}>{list.map((p, i) => {
    const locked = !!p.delivery || (!!p.id && p.id === thread.pendingInput?.id);
    const attachments = p.attachmentCount ?? p.images.length;
    return <div className="queued-row" key={p.id ?? i}>
      <div className="queued-preview" title={queuedInputPreview(p)}>{queuedInputPreview(p) || "첨부한 파일"}</div>
      {attachments > 0 && <span className="queued-attachments muted small" aria-label={`첨부 ${attachments}개`}><Paperclip size={12} />{attachments}</span>}
      {locked && <span className="spinner" role="status" aria-label="전달 중" />}
      <div className="queued-actions">
        <button className="icon-btn" aria-label={`${i + 1}번째 대기 지시 수정`} disabled={locked || !p.id} onClick={() => setEdit({ id: p.id!, text: queuedInputPreview(p) })}><Pencil size={15} /></button>
        <button className="icon-btn" aria-label={`${i + 1}번째 대기 지시 삭제`} disabled={locked || !p.id} onClick={() => change(p, "delete")}><Trash2 size={15} /></button>
        <button className="icon-btn" aria-label={`${i + 1}번째 대기 지시 위로`} disabled={locked || !p.id || i === 0} onClick={() => change(p, "up")}><ArrowUp size={15} /></button>
        <button className="icon-btn" aria-label={`${i + 1}번째 대기 지시 아래로`} disabled={locked || !p.id || i === list.length - 1} onClick={() => change(p, "down")}><ArrowDown size={15} /></button>
      </div>
    </div>;
  })}</div><Dialog.Root open={!!edit} onOpenChange={(v) => { if (!v) setEdit(null); }}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title="대기 지시 수정" className="dialog" aria-describedby={undefined}>{edit && <form onSubmit={(e) => { e.preventDefault(); send({ type: "updatePendingInput", threadId: thread.id, inputId: edit.id, action: "edit", text: edit.text }); setEdit(null); }}><label>내용<textarea autoFocus required maxLength={20_000} rows={8} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} /></label><div className="dialog-actions"><button className="btn primary" disabled={!edit.text.trim()}>저장</button></div></form>}</Dialog.Content></Dialog.Portal></Dialog.Root></div>;
}
