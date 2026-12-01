import { useEffect, useRef, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import type { Thread } from "../../../packages/core/src/types.ts";
import { backupJson, exportArchive, exportMarkdown } from "./backup.ts";
import { formatBytes } from "./fileCache.ts";

export function BackupSection() {
  const [open, setOpen] = useState(false);
  return <section id="backup" tabIndex={-1} className="settings-section"><div className="field-label">백업</div><p className="muted small">대화와 설정을 파일로 보관합니다.</p><button className="btn" onClick={() => setOpen(true)}>백업 열기</button>{open && <ExportDialog onClose={() => setOpen(false)} />}</section>;
}
export function ExportDialog({ thread, onClose }: { thread?: Thread; onClose: () => void }) {
  const [include, setInclude] = useState(false), [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<{ bytes: number; count: number }>();
  const abort = useRef<AbortController>();
  useEffect(() => { const ctl = new AbortController(); void backupJson<{ bytes: number; count: number }>("/api/export/stats", ctl.signal).then(setStats, () => {}); return () => { ctl.abort(); abort.current?.abort(); }; }, []);
  const run = async () => {
    const ctl = new AbortController(); abort.current = ctl; setBusy(true); setNote("준비 중…");
    try { if (thread) { await exportMarkdown(thread, ctl.signal); setNote("대화를 내보냈습니다."); } else await exportArchive(include, ctl.signal, setNote); }
    catch (e) { setNote(ctl.signal.aborted ? "취소했습니다." : (e as Error).message); }
    finally { setBusy(false); }
  };
  return <Dialog.Root open onOpenChange={(v) => { if (!v) { abort.current?.abort(); onClose(); } }}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={thread ? "대화 내보내기" : "백업"} className="dialog export-dialog" aria-describedby={undefined}>
    <p>{thread ? "대화와 첨부 목록을 Markdown으로 저장합니다." : "프로젝트, 대화, 결정, 저장한 프롬프트와 설정을 ZIP으로 저장합니다."}</p>
    {!thread && <><label className="check"><input type="checkbox" checked={include} disabled={busy} onChange={(e) => setInclude(e.target.checked)} />첨부 파일 포함</label><p className="muted small">{stats ? `허브에 있는 파일 ${stats.count}개 · ${formatBytes(stats.bytes)}` : "첨부 크기 확인 중…"}</p><p className="muted small">허브 사본을 하나씩 받습니다. PC에만 있는 파일은 포함되지 않습니다. 파일이 많으면 브라우저 저장 공간이 필요합니다.</p></>}
    <p role="status">{note}</p><div className="dialog-actions"><button className="btn" disabled={busy || (!thread && !stats)} onClick={() => void run()}>지금 내보내기</button>{busy && <button className="btn" onClick={() => abort.current?.abort()}>취소</button>}</div>
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
