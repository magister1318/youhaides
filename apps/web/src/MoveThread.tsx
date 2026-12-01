import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import type { Project, Thread, UiCommand } from "../../../packages/core/src/types.ts";
import type { AdeState } from "./useAde.ts";

export function MoveThreadDialog({ thread, project, state, send, onClose }: { thread: Thread; project: Project; state: AdeState; send: (cmd: UiCommand) => void; onClose: () => void }) {
  const [target, setTarget] = useState(""), [ack, setAck] = useState(false), [mapping, setMapping] = useState(""), [path, setPath] = useState("");
  useEffect(() => { send({ type: "loadMoveInfo", threadId: thread.id }); }, [thread.id, project.folderMappings, state.runners]);
  const info = state.moveInfo?.threadId === thread.id ? state.moveInfo : undefined;
  const from = state.runners.find((r) => r.id === (info?.from ?? thread.runnerId ?? project.runnerId));
  return <Dialog.Root open onOpenChange={(v) => { if (!v) onClose(); }}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title="다른 PC로 옮기기" className="dialog move-thread" aria-describedby={undefined}>
    <p>현재 PC: {from?.name ?? "알 수 없음"}</p>
    {!info ? <p>PC 상태 확인 중…</p> : <>
      <p className="warn-text">옛 PC에만 있는 파일과 작업 사본의 변경은 옮겨지지 않습니다.</p>
      <p>{info.uncommitted === null ? "커밋하지 않은 변경은 PC에서 보고하지 않았습니다." : info.uncommitted ? "커밋하지 않은 변경이 있습니다." : "보고된 커밋 전 변경은 없습니다."}</p>
      <p>{info.unpushed === null ? "푸시 여부는 PC에서 보고하지 않았습니다." : info.unpushed ? "푸시하지 않은 커밋이 있습니다." : "보고된 미전송 커밋은 없습니다."}</p>
      {thread.activeTurnId && <p className="muted small">작업 중입니다. 끝나면 옮기도록 예약할 수 있습니다. 그동안 생기는 로컬 변경도 옮겨지지 않습니다.</p>}
      <div className="move-targets">{info.targets.map((r) => <div key={r.runnerId}><label className="check"><input type="radio" name="move-pc" checked={target === r.runnerId} disabled={!!r.reason} onChange={() => setTarget(r.runnerId)} /><span>{r.name}{r.reason && <span className="muted small"> · {r.reason}</span>}</span></label>{project.repoPath && r.reason?.includes("폴더") && <button className="btn" onClick={() => { setMapping(r.runnerId); setPath(""); }}>폴더 연결</button>}</div>)}</div>
      {mapping && <div className="field"><label>대상 PC의 프로젝트 폴더<input value={path} onChange={(e) => setPath(e.target.value)} placeholder="예: C:\\work\\project" /></label><button className="btn" disabled={!path.trim()} onClick={() => { send({ type: "mapProjectFolder", projectId: project.id, runnerId: mapping, path }); setMapping(""); }}>연결</button></div>}
      <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />로컬 변경이 옮겨지지 않는 것을 확인했습니다.</label>
      <p className="muted small">최근 대화와 필요한 첨부를 이어받아 새 세션에서 시작합니다.</p>
      <div className="dialog-actions"><button className="btn" disabled={!ack || !target || !!info.targets.find((r) => r.runnerId === target)?.reason} onClick={() => { send({ type: "moveThread", threadId: thread.id, runnerId: target, afterTurn: true, acceptLocalChanges: ack }); onClose(); }}>{thread.activeTurnId || thread.state === "working" ? "작업이 끝나면 옮기기" : "옮기기"}</button></div>
    </>}
    {thread.pendingMove && <button className="btn" onClick={() => { send({ type: "cancelThreadMove", threadId: thread.id }); onClose(); }}>이동 예약 취소</button>}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
